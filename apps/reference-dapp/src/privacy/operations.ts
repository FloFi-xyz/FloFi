// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';
import { getAddressEncoder, getBase58Decoder, getProgramDerivedAddress, address as kitAddress } from '@solana/kit';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { ManagedDeposit } from '../server/cloak-deposit';
import type { CloakAccount } from './account';
import type { AccountScan } from './recovery';
import type { OperationKind, OperationRecord } from './journal';
import { privacyMint } from './provider';
import { privacyWalletMode } from './vault';
import { cloakSwapQuote } from '../app/cloak-quote-action';
import { cloakRpc, retryRead } from './rpc';
import { cloakExecutionGate, cloakExternalDepositGate } from '../app/cloak-execution-action';

/**
 * BUILD-PRIVACY-003: Cloak operations on Solana Mainnet for SOL, USDC, USDT and BRS (BUILD-FLOFI-SOLANA-PRIVACY-001), following FloFi's lifecycle:
 * intent → preparation (fresh scan, live fees, balances, note selection) → Review (a digest over every reviewed
 * field) → authorization (the person's click) → wallet signature and proof → submission → finalized reconciliation.
 * Every protocol rule comes from the SDK or the chain: no FloFi ceiling, no assumed fee, no silent public fallback.
 */
export type PrivacyAsset = 'SOL' | 'USDC' | 'USDT' | 'BRS';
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
// What a deposit costs the wallet besides its amount: two signature checks (the wallet and Cloak's risk quote) plus the SDK's priority fee,
// and the rent of the accounts it creates (two one-byte nullifier markers and the risk nonce). Rent is read from the chain at Review.
// The server's pre-sign review refuses a simulated debit above its own fixed ceiling (server/cloak-deposit.ts).
const DEPOSIT_FEES_LAMPORTS = 130_000n;
// The SDK's own lookup table (its fallback when Cloak's relay table is unavailable) holds at most 20 addresses after a 56-byte header.
const LOOKUP_TABLE_BYTES = 56n + 20n * 32n;
async function depositRent(rpc: sdk.CloakRpc, signal: AbortSignal) {
  const [marker, empty, table] = await Promise.all([1n, 0n, LOOKUP_TABLE_BYTES].map(size =>
    rpc.getMinimumBalanceForRentExemption(size, { commitment: 'confirmed' }).send({ abortSignal: signal })));
  return { accounts: 2n * BigInt(marker!) + BigInt(empty!), keep: BigInt(empty!), table: BigInt(table!) };
}
type ManagedContext = { review: ManagedDeposit; receipt: string; noteSalt: bigint };
// Keep salts out of serializable plans, server actions and journals. Recreate the note from the live owner at execution.
const externalFees = new WeakMap<OperationPlan, bigint>();
const managedReviews = new WeakMap<OperationPlan, ManagedContext>();
// Protocol minimums (SDK README, "Fees and limits"; BRS: the SDK's `MIN_DEPOSIT_SPL_BASE_UNITS`, one token for every SPL pool): DepositTooSmall below these.
const MINIMUM_DEPOSIT: Readonly<Record<PrivacyAsset, bigint>> = { SOL: 10_000_000n, USDC: 1_000_000n, USDT: 1_000_000n, BRS: 1_000_000n };
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export class CloakOperationError extends Error {}
/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P10): why an operation stopped before anything left the wallet, in the person's terms. Before, every such stop
 * that was not one of FloFi's own refusals read "Nothing was sent", so a declined wallet prompt and a Cloak service FloFi could not reach (the
 * SDK's requests before the first signature, such as the viewing-key challenge) looked the same, and neither said what to do. Only used where
 * `failedBeforeSubmission` already proved that nothing was sent; it never changes whether a record ends FAILED or UNCERTAIN.
 */
export function preSignatureCode(cause: unknown, messageSigned = false): string {
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  // The SDK rethrows a deposit signer's error inside its own sentence ("Relay returned an error: …"), so the code is matched wherever it stands.
  if (sdk.isWalletRejection(cause) || /\bFLOFI_WALLET_REJECTED\b|\buser (?:rejected|denied|cancell?ed)\b/i.test(message)) return 'CLOAK_SIGNATURE_REJECTED';
  // "Nothing was signed" holds only while no message signature left the wallet (a deposit's viewing-key or risk-quote message may have).
  if (!messageSigned && /\b(?:failed to fetch|networkerror|network request failed|load failed)\b/i.test(message)) return 'CLOAK_RELAY_UNREACHABLE';
  return 'CLOAK_OPERATION_REFUSED';
}
/** Journal code of a deposit whose wallet signed it more than once (see reconcileOperation). */
const RESIGNED = 'CLOAK_DEPOSIT_RESIGNED';
/** A deposit settled from its note in a verified scan, not from a transaction status. */
const FROM_NOTE = 'CLOAK_SETTLED_FROM_NOTE';
/** A signed-once deposit whose transaction can no longer land and is unknown to the chain; a later scan plus finalized marker absence may conclude it. */
const EXPIRING = 'CLOAK_DEPOSIT_EXPIRING';
/** How much later than the EXPIRING mark a scan must have started before rechecking chain evidence. */
const EXPIRY_SETTLE_MS = 30_000;
/** How long past its Review deadline an unsigned (AUTHORIZED) record is left alone, and a just-authenticated spend to its own tab. */
const ABANDONED_MARGIN_MS = 5 * 60_000;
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
  const source = await associatedTokenAccount(owner, privacyMint(asset));
  const { value } = await rpc.getTokenAccountsByOwner(sdk.toAddress(owner), { mint: sdk.toAddress(privacyMint(asset)) },
    { commitment: 'confirmed', encoding: 'jsonParsed' }).send({ abortSignal: signal });
  const matches = value.filter(entry => entry.pubkey === source);
  if (!matches.length) return { asset: 0n, lamports: BigInt(lamports) };
  const info = matches[0]!.account.data.parsed?.info;
  const amount = info?.tokenAmount?.amount;
  if (matches.length !== 1 || info?.owner !== owner || info?.mint !== privacyMint(asset) || info?.state !== 'initialized' ||
      Number(info?.tokenAmount?.decimals) !== SOLANA_MAINNET_TOKENS[asset].decimals ||
      typeof amount !== 'string' || !/^\d+$/.test(amount)) return refuse('CLOAK_PUBLIC_BALANCE_UNAVAILABLE');
  return { asset: BigInt(amount), lamports: BigInt(lamports) };
}

// Both the picker and Review use the connected account's native balance or its exact source ATA.
// The wallet must also keep Solana's minimum. SPL deposits can require a lookup table and vault ATA.
async function depositFunding(account: CloakAccount, asset: PrivacyAsset, rpc: sdk.CloakRpc, signal: AbortSignal) {
  const mode = privacyWalletMode(account.session) ?? refuse('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
  const [balance, rent] = await Promise.all([
    retryRead(() => publicBalance(rpc, account.address, asset, signal), signal),
    retryRead(() => depositRent(rpc, signal), signal),
  ]).catch(() => refuse('CLOAK_PUBLIC_BALANCE_UNAVAILABLE'));
  const externalFee = DEPOSIT_FEES_LAMPORTS + rent.accounts;
  const fallback = asset === 'SOL' ? 0n : 2_039_280n + 5_000n + rent.table;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): FloFi Wallet's Review counts the fallback when the wallet can pay it, and only then may the table be signed.
  // With less SOL it keeps the ordinary route, which needs none of it.
  const setup = mode === 'messages' && fallback > 0n && balance.lamports >= externalFee + fallback + rent.keep;
  const networkFee = externalFee + (mode === 'full' || setup ? fallback : 0n);
  const remaining = balance.lamports - networkFee - rent.keep;
  if (remaining < 0n) refuse('CLOAK_NETWORK_FEE_UNAVAILABLE');
  return { mode, balance, networkFee, externalFee, setup, maximum: asset === 'SOL' ? remaining : balance.asset };
}

const readFee = (rpc: sdk.CloakRpc, asset: PrivacyAsset, signal: AbortSignal) =>
  retryRead(() => sdk.readPoolFeeConfig(rpc, sdk.toAddress(privacyMint(asset)), sdk.CLOAK_PROGRAM_ID), signal)
    .catch(() => refuse('CLOAK_FEE_UNAVAILABLE'));

export type AmountRange = { minimum: bigint; maximum: bigint };
export function percentageUnits(range: AmountRange, percent: 25 | 50 | 75 | 100) {
  const units = range.maximum * BigInt(percent) / 100n;
  return units >= range.minimum ? units : null;
}

/** Read-only limits for one operation. Only unreserved, verified notes fit the two-input circuit.
 * Withdrawals are entered as net received, swaps as gross SOL sold. */
export async function operationRange(account: CloakAccount, scan: AccountScan, kind: OperationKind, asset: PrivacyAsset, cancel: AbortSignal): Promise<AmountRange> {
  account.check();
  const signal = AbortSignal.any([cancel, account.expired, AbortSignal.timeout(20_000)]);
  if (kind === 'deposit') {
    const { maximum } = await depositFunding(account, asset, cloakRpc(), signal);
    return { minimum: MINIMUM_DEPOSIT[asset], maximum };
  }
  if (kind === 'swap' && asset !== 'SOL') return refuse('CLOAK_SWAP_PAIR_UNSUPPORTED');
  const gross = spendableInOne(scan.notes, asset);
  if (kind === 'transfer' || !gross) return { minimum: 1n, maximum: gross };
  const fee = await readFee(cloakRpc(), asset, signal);
  const net = sdk.withdrawalNetFor(gross, fee);
  if (!net) return refuse('CLOAK_AMOUNT_BELOW_FEE');
  return kind === 'withdraw' ? { minimum: 1n, maximum: net } : { minimum: sdk.withdrawalGrossFor(1n, fee), maximum: gross };
}

/** Preparation: everything the Review shows, read now. Nothing is signed or reserved here. */
export async function prepareOperation(account: CloakAccount, scan: AccountScan, intent: OperationIntent, expectedMaximum?: bigint): Promise<OperationPlan> {
  account.check();
  // BUILD-PRIVACY-009: FloFi's same-origin RPC route; the public endpoint refuses browser origins.
  let client: sdk.CloakRpc | undefined;
  const rpc = () => client ??= cloakRpc(), signal = AbortSignal.any([account.expired, AbortSignal.timeout(20_000)]);
  const base = { id: randomId(), wallet: account.address, expiresAt: Date.now() + REVIEW_TTL_MS };
  if (intent.kind !== 'swap' && !['SOL', 'USDC', 'USDT', 'BRS'].includes(intent.asset)) refuse('CLOAK_ASSET_UNSUPPORTED');
  let plan: Omit<OperationPlan, 'digest'>;
  let managed: ManagedContext | undefined;
  let externalFee: bigint | undefined;
  switch (intent.kind) {
    case 'deposit': {
      if (intent.amount < MINIMUM_DEPOSIT[intent.asset]) refuse('CLOAK_DEPOSIT_BELOW_MINIMUM');
      const funding = await depositFunding(account, intent.asset, rpc(), signal);
      const { mode, balance, networkFee, setup, maximum } = funding;
      externalFee = funding.externalFee;
      if (expectedMaximum !== undefined && expectedMaximum !== maximum) refuse('CLOAK_REVIEW_CHANGED');
      if (balance.asset < intent.amount) refuse('CLOAK_PUBLIC_BALANCE_INSUFFICIENT');
      if (maximum < intent.amount) refuse('CLOAK_NETWORK_FEE_UNAVAILABLE');
      if (mode === 'messages') {
        const { owner, nk } = account.keys();
        const { utxo, noteSalt } = await sdk.createRecoverableDepositUtxo({ amount: intent.amount, viewingKeyNk: nk, ownerUtxoKeypair: owner,
          mintAddress: sdk.toAddress(privacyMint(intent.asset)) });
        const commitment = (await sdk.computeUtxoCommitment(utxo)).toString(16).padStart(64, '0');
        const review: ManagedDeposit = { ...base, asset: intent.asset, amount: String(intent.amount), feeLimit: String(externalFee), commitment, ...setup ? { setup } : {} };
        account.check();
        const { floFiDepositReview } = await import('../app/flofi-wallet-action');
        const receipt = await floFiDepositReview(review).catch(() => null);
        if (!receipt) {
          // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): a pause or an ended session is said as such, by the gate every other wallet's deposit asks.
          const gate = await cloakExecutionGate(account.accountId, account.address).catch(() => null);
          return refuse(gate && !gate.ok ? gate.code : 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
        }
        managed = { review, receipt, noteSalt };
      }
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
      try { sdk.toAddress(intent.recipient.trim()); } catch { return refuse('CLOAK_RECIPIENT_INVALID'); }
      const fee = await readFee(rpc(), intent.asset, signal);
      if (expectedMaximum !== undefined && expectedMaximum !== sdk.withdrawalNetFor(spendableInOne(scan.notes, intent.asset), fee))
        refuse('CLOAK_REVIEW_CHANGED');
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
      const fee = await readFee(rpc(), 'SOL', signal);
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
  const prepared = { ...plan, digest: await planDigest(plan) };
  if (managed) managedReviews.set(prepared, managed);
  else if (externalFee) externalFees.set(prepared, externalFee);
  return prepared;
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
type Signing = {
  /** A signed deposit left this signer for the SDK. From then on no refusal, rejection or error proves that nothing was sent. */
  deposit: boolean;
  /** The SDK's lookup-table transaction was signed (and is sent by the SDK): public SOL moved even if the deposit itself never does. */
  table: boolean;
  /**
   * Runs before signed deposit bytes are handed to the SDK: the journal learns the transaction's signature first, with a block height
   * after which that transaction can no longer land (absent when it could not be read).
   */
  onDeposit: (signature: Uint8Array, transaction: Uint8Array, validUntil?: number) => Promise<void>;
  /** A message signature left this signer for the SDK. Cloak's relay accepts a spend only with one, so before it nothing can be sent. */
  message: boolean;
  /** Runs before the first message signature is handed to the SDK: the journal learns that the wallet has signed. */
  onMessage: () => Promise<void>;
  progress?: ExecutionProgress;
  messageStage?: 'registering' | 'quote';
  returned?: boolean;
  /** The proof and public inputs of the first deposit request of this run. */
  proof?: string;
  /** The first refusal this signer raised (the SDK may rethrow it wrapped). */
  refusal?: string;
};
/**
 * The SDK may ask for the same deposit again (a fresh blockhash after an expiry or a transport error). The chain lets a deposit's
 * nullifiers land once, so a second signature is safe only for the SAME proof and public inputs: anything else could be a second deposit.
 */
async function sameDeposit(signing: Signing, transaction: Uint8Array): Promise<boolean> {
  const { parseTransaction, parseMessageV0 } = await import('@defi-workflow-engine/reference-compiler');
  let proof: string;
  try {
    const data = parseMessageV0(parseTransaction(transaction).message).instructions.at(-1)!.data;
    if (data.length !== 581) return false;
    proof = Array.from(data.subarray(1, 521), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return false; }
  if (signing.proof === undefined) signing.proof = proof;
  return signing.proof === proof;
}
/**
 * Whether a failed execution provably sent nothing, so its record can end FAILED and release what it reserved. A deposit moves funds only
 * through a transaction signed here: until one left the signer nothing can have been sent, whatever stopped the run; once one did, a later
 * refusal or a declined second prompt says nothing about the first. Spends are submitted by Cloak's relay after the wallet authenticates
 * the request with a message signature: until one left the signer nothing can have been sent either, and after that neither a later rejection nor an error message
 * proves non-submission.
 */
export function failedBeforeSubmission(kind: OperationKind, signed: boolean, message: string): boolean {
  // `signed`: a signed deposit transaction (deposits) or any message signature (spends) left the signer for the SDK.
  void kind; void message;
  return !signed;
}

/**
 * A deposit transaction's blockhash is at most as recent as the chain at the moment the wallet is asked, and stays valid for 150 blocks.
 * The read may come from a node that lags, so the bound adds as many again: past it, the transaction cannot land.
 */
const BLOCKHASH_BLOCKS = 150, LAG_BLOCKS = 150;
async function depositBound(): Promise<number | undefined> {
  try {
    const height = Number(await cloakRpc().getBlockHeight({ commitment: 'confirmed' }).send({ abortSignal: AbortSignal.timeout(4_000) }));
    return Number.isSafeInteger(height) && height > 0 ? height + BLOCKHASH_BLOCKS + LAG_BLOCKS : undefined;
  } catch { return undefined; }
}

export function walletSigner(account: CloakAccount, expiresAt: number, signing: Signing, managed?: ManagedContext, external?: ManagedDeposit) {
  // The SDK wraps errors thrown by its signer, so keep this run's own refusal code for the outcome.
  const deny = (code: string): never => { signing.refusal ??= code; return refuse(code); };
  // An SDK transport retry can arrive even if the wallet timed out during
  // its first prompt. Each Review allows one setup and one deposit prompt.
  let depositPrompted = false, setupPrompted = false;
  function claimPrompt(setup: boolean) {
    checkPrompt();
    if (depositPrompted || (setup && setupPrompted)) deny('CLOAK_OUTCOME_UNKNOWN');
    if (setup) setupPrompted = true;
    else depositPrompted = true;
  }
  const wire = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
  const checkPrompt = () => {
    try { account.check(); } catch (cause) { if (cause instanceof CloakOperationError) signing.refusal ??= cause.message; throw cause; }
    if (Date.now() > expiresAt) deny('CLOAK_REVIEW_EXPIRED');
  };
  const { session } = account, features = session.wallet.features as unknown as WalletFeatures;
  // The relay can receive a spend without touching FloFi's transaction RPC. Proof generation
  // and a wallet prompt can each outlive the session or an operator pause.
  async function checkGate(depositor?: string) {
    checkPrompt();
    const gate = await cloakExecutionGate(account.accountId, depositor).catch(() => ({ ok: false as const, code: 'CLOAK_UNAVAILABLE' }));
    if (!gate.ok) deny(gate.code);
    checkPrompt();
  }
  async function signMessage(message: Uint8Array): Promise<Uint8Array> {
    if (signing.deposit || depositPrompted) return deny('CLOAK_OUTCOME_UNKNOWN');
    await checkGate();
    signing.progress?.('message');
    let result: { signedMessage?: Uint8Array; signature: Uint8Array } | undefined;
    try { [result] = await features['solana:signMessage'].signMessage({ account: session.account, message }); }
    catch (cause) {
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): what FloFi Wallet refused before Privy was asked (still loading, sign in again) keeps its own code. A cancel
      // and an unknown outcome are told by `preSignatureCode` and the journal, as for any wallet.
      if (cause instanceof Error && /^FLOFI_WALLET_(?!REJECTED$|SIGNATURE_UNKNOWN$)[A-Z_]+$/.test(cause.message)) return deny(cause.message);
      throw cause;
    }
    signing.progress?.(signing.messageStage ?? 'registering');
    await checkGate();
    const signature = result?.signature;
    if (!(signature instanceof Uint8Array) || signature.byteLength !== 64) return deny('CLOAK_WALLET_RESPONSE_INVALID');
    if (result!.signedMessage instanceof Uint8Array &&
        (result!.signedMessage.length !== message.length || result!.signedMessage.some((b, i) => b !== message[i]))) return deny('CLOAK_WALLET_RESPONSE_INVALID');
    // The journal learns that the wallet signed before the signature goes anywhere (see `Signing.onMessage`).
    if (!signing.message) { await signing.onMessage(); signing.message = true; }
    return signature.slice();
  }
  const signer = sdk.signerFromTransactionBytes({
    address: sdk.toAddress(account.address),
    async signTransaction(input) {
      // The SDK may retry a transport error with a fresh blockhash. Once
      // signed bytes escape, only observation is allowed for this Review.
      if (signing.deposit || depositPrompted) return deny('CLOAK_OUTCOME_UNKNOWN');
      signing.progress?.('validating');
      const transaction = Uint8Array.from(input);
      checkPrompt();
      if (managed) {
        // Check the encrypted recovery note locally. The server independently checks its envelope, owner,
        // amount, output commitment and simulation, but deliberately cannot decrypt it.
        const { parseTransaction, parseMessageV0 } = await import('@defi-workflow-engine/reference-compiler');
        let data: Uint8Array | undefined, legacy = false;
        try {
          const message = parseTransaction(transaction).message;
          legacy = (message[0]! & 0x80) === 0;
          data = legacy ? undefined : parseMessageV0(message).instructions.at(-1)?.data;
        } catch { data = undefined; }
        const { signReviewedDeposit } = await import('../wallet/flofi-privy-signer');
        // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the server's refusal keeps its own code (the SDK would rethrow it as a relay error), a cancel is a cancel, and
        // the wallet is said to be asked only when it is. Nothing signed left this signer, so the record ends "Not executed".
        const sign = (stage: 'signing' | 'table') => signReviewedDeposit(managed.review, managed.receipt, transaction, checkPrompt,
          () => signing.progress?.(stage), stage === 'table').catch((cause: unknown) => {
          const code = cause instanceof Error ? cause.message : '';
          if (code === 'FLOFI_WALLET_REJECTED') return deny('CLOAK_SIGNATURE_REJECTED');
          if (code === 'FLOFI_WALLET_SIGNATURE_UNKNOWN') return deny('CLOAK_SIGNATURE_FAILED');
          if (/^[A-Z][A-Z0-9_]{2,80}$/.test(code)) return deny(code);
          throw cause;
        });
        if (legacy) {
          // The SDK's own lookup table (its fallback when Cloak's relay cannot supply one), as other wallets sign it: once, only when this Review counted its cost.
          if (!managed.review.setup || signing.table) return deny('CLOAK_LOOKUP_TABLE_REQUIRED');
          claimPrompt(true);
          const signed = await sign('table');
          signing.returned = true;
          signing.progress?.('signed');
          await checkGate(account.address);
          signing.table = true;
          signing.progress?.('setup');
          return signed;
        }
        if (!data || data.length !== 581) return deny('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
        const note = await sdk.decryptCompactChainNote(data.slice(524), account.keys().nk, [managed.review.commitment]).catch(() => null);
        if (note?.noteSalt !== managed.noteSalt) return deny('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
        claimPrompt(false);
        const bound = depositBound();
        const signed = await sign('signing');
        signing.returned = true;
        signing.progress?.('signed');
        const validUntil = await bound;
        await checkGate(account.address);
        await signing.onDeposit(signed.slice(1, 65), transaction, validUntil);
        signing.deposit = true;
        signing.progress?.('submitting');
        return signed;
      }
      let lookup = false;
      // Read while the server reviews and the wallet asks: the bound costs the deposit no time.
      const bound = external ? depositBound() : undefined;
      if (external) {
        // BUILD-PRIVACY-010 P07: the server checks the unsigned SDK bytes before the wallet is asked: the pinned deposit layout, this
        // account's wallet, the reviewed asset, amount and commitment, and a simulation. A refusal here means THIS request was not signed;
        // whether an earlier one of the same deposit was is what `signing` remembers (the SDK asks again after an expired blockhash).
        // Only the SDK's own lookup-table fallback is a legacy message; every deposit is v0.
        const { parseTransaction } = await import('@defi-workflow-engine/reference-compiler');
        try { lookup = (parseTransaction(transaction).message[0]! & 0x80) === 0; } catch { return deny('CLOAK_WALLET_DEPOSIT_UNSUPPORTED'); }
        if (!lookup && !await sameDeposit(signing, transaction)) return deny(signing.deposit ? 'CLOAK_OUTCOME_UNKNOWN' : 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
        if (lookup && (signing.table || external.asset === 'SOL')) return deny('CLOAK_LOOKUP_TABLE_REQUIRED');
        const allowed = await cloakExternalDepositGate(account.accountId, external, wire(transaction), lookup).catch(() => 'CLOAK_RPC_UNAVAILABLE' as const);
        checkPrompt();
        if (allowed !== true) return deny(allowed || 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
      }
      claimPrompt(lookup);
      signing.progress?.(lookup ? 'table' : 'signing');
      const [result] = await features['solana:signTransaction'].signTransaction({ account: session.account, transaction: transaction.slice(), chain: session.chain });
      if (!result || !(result.signedTransaction instanceof Uint8Array)) return deny('CLOAK_WALLET_RESPONSE_INVALID');
      signing.progress?.('signed');
      checkPrompt();
      const signed = Uint8Array.from(result.signedTransaction);
      if (external) {
        // FloFi's route relays only the reviewed layout. A wallet that returns other bytes (an added instruction, another fee) is told so
        // here, before anything is sent, instead of being refused after the fact.
        const { signedSameTransaction } = await import('../wallet/flofi-solana-wallet');
        if (!signedSameTransaction(transaction, signed)) return deny('CLOAK_WALLET_CHANGED_TRANSACTION');
        // A signature by another key (a wallet that switched its account without saying so) would be journaled and then refused by the
        // route: it is refused here instead, while nothing of this request has been recorded or sent.
        const { verifyEd25519 } = await import('@defi-workflow-engine/reference-compiler');
        if (!verifyEd25519(signed.slice(1, 65), transaction.slice(65), account.address)) return deny(signing.deposit ? 'CLOAK_OUTCOME_UNKNOWN' : 'CLOAK_WALLET_SIGNATURE_INVALID');
        signing.returned = true;
        const validUntil = await bound;
        await checkGate(account.address);
        if (lookup) signing.table = true;
        else { await signing.onDeposit(signed.slice(1, 65), transaction, validUntil); signing.deposit = true; }
      }
      signing.progress?.(lookup ? 'setup' : 'submitting');
      return signed;
    },
    signMessage,
  });
  return { signer, signMessage };
}

export type ExecutionStage = 'admission' | 'claimed' | 'registration' | 'message' | 'registering' | 'proving' | 'building' | 'quote' |
  'table' | 'setup' | 'validating' | 'signing' | 'signed' | 'submitting' | 'submitted' | 'confirming' | 'settling' | 'syncing';
export type ExecutionProgress = (stage: ExecutionStage) => void;

// SDK status text can include addresses, signatures or provider error bodies.
// Only these fixed labels may leave the execution boundary.
export function sdkStage(text: string): ExecutionStage | undefined {
  if (/^Validating transaction/.test(text)) return 'registration';
  if (/^Registering viewing/.test(text)) return 'registering';
  if (/^(Fetching Merkle|Generating |Downloading circuit|Converting proof)/.test(text)) return 'proving';
  if (/^(Building transaction|Loading pre-built|Creating address lookup|Requesting .*lookup table)/.test(text)) return 'building';
  if (/^Fetching risk quote/.test(text)) return 'quote';
  if (/^Confirming transaction/.test(text)) return 'confirming';
  if (/^Verifying the transaction/.test(text)) return 'settling';
  return undefined;
}

/**
 * BUILD-FLOFI-CLOAK-FINAL-POLISH-001 (P01): the prover's two pinned artifacts (23 MB) were first fetched after Authorize, in line before the
 * proof and the wallet prompt. While a Review is on screen they are fetched once in the background through the SDK's own verifier: the same
 * pinned base, the same digest check, the same page cache that proving reads (and digest-checks again at use). A failed fetch is forgotten,
 * so proving fetches them itself as before. Nothing is signed, recorded or sent.
 */
let circuitWarmup: Promise<void> | undefined, circuitsReady = false;
export function warmCircuits(): void {
  if (circuitWarmup) return;
  const pending: Promise<void> = Promise.resolve().then(() => sdk.assertTransactionCircuitIntegrity(sdk.DEFAULT_TRANSACTION_CIRCUITS_URL))
    .then(() => { circuitsReady = true; }, () => { if (circuitWarmup === pending) circuitWarmup = undefined; });
  circuitWarmup = pending;
}

/**
 * Executes exactly the reviewed plan, once. The digest is recomputed and the journal claims it before any prompt; a
 * second tab or a repeated click is refused. An outcome the SDK cannot confirm becomes UNCERTAIN and is reconciled
 * from chain and the note index, never resubmitted.
 */
export async function executeOperation(account: CloakAccount, plan: OperationPlan, progress: ExecutionProgress = () => {},
  batchId?: string): Promise<OperationRecord> {
  await admitOperation(account, plan);
  return admitted(account, plan, progress, batchId);
}

/**
 * Every refusal that precedes the journal: nothing is recorded, claimed or asked of the wallet. Callers that claim something else for
 * the operation first (a scheduled run, a recovery step) ask this before they do, so a refusal here does not use that claim up.
 */
export async function admitOperation(account: CloakAccount, plan: OperationPlan): Promise<void> {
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
  // BUILD-PRIVACY-009: the operator's emergency pause and the active session, checked before anything is recorded or any wallet prompt.
  // Private sends, withdrawals and swaps are submitted by Cloak's relay, not through FloFi's route, so the route alone cannot pause them.
  const gate = await cloakExecutionGate(account.accountId, plan.kind === 'deposit' ? account.address : undefined).catch(() => ({ ok: false as const, code: 'CLOAK_UNAVAILABLE' }));
  if (!gate.ok) refuse(gate.code);
}

async function admitted(account: CloakAccount, plan: OperationPlan, progress: ExecutionProgress, batchId?: string): Promise<OperationRecord> {
  const { owner, nk } = account.keys();
  const connection = cloakRpc();
  const managed = managedReviews.get(plan);
  if (plan.kind === 'deposit' && privacyWalletMode(account.session) !== (managed ? 'messages' : 'full')) refuse('CLOAK_REVIEW_CHANGED');
  let deposit: Awaited<ReturnType<typeof sdk.createRecoverableDepositUtxo>> | undefined, expected: bigint | undefined;
  if (plan.kind === 'deposit') {
    deposit = await sdk.createRecoverableDepositUtxo({ ...managed ? { noteSalt: managed.noteSalt } : {}, amount: plan.amount, viewingKeyNk: nk, ownerUtxoKeypair: owner, mintAddress: sdk.toAddress(privacyMint(plan.asset)) });
    expected = await sdk.computeUtxoCommitment(deposit.utxo);
    if (managed && managed.review.commitment !== expected.toString(16).padStart(64, '0')) refuse('CLOAK_REVIEW_CHANGED');
  }
  // An external wallet's deposit is reviewed by the server from its public fields only, before the wallet prompt.
  const external: ManagedDeposit | undefined = plan.kind === 'deposit' && !managed && expected !== undefined
    ? { id: plan.id, wallet: plan.wallet, asset: plan.asset, amount: plan.amount.toString(), feeLimit: String(externalFees.get(plan) ?? 0n), commitment: expected.toString(16).padStart(64, '0'), expiresAt: plan.expiresAt } : undefined;
  const execution: { stage: ExecutionStage } = { stage: 'claimed' };
  const report: ExecutionProgress = value => { execution.stage = value; progress(value); };
  const signing: Signing = { progress: report, deposit: false, table: false, onDeposit: async () => undefined, message: false, onMessage: async () => undefined };
  const { signer, signMessage } = walletSigner(account, plan.expiresAt, signing, managed, external);
  const common = { connection, programId: sdk.CLOAK_PROGRAM_ID, relayUrl: sdk.CLOAK_PRODUCTION_RELAY_URL, walletPublicKey: sdk.toAddress(account.address), signMessage,
    chainNoteViewingKeyNk: nk, ownerUtxoKeypair: owner, onProgress: (text: string) => {
      const next = sdkStage(text);
      if (next === 'quote' || next === 'registering') signing.messageStage = next;
      if (next && execution.stage !== next) report(next);
    } };
  // P01: a download the Review started finishes here rather than being repeated beside it by the prover; nothing is recorded yet. It is
  // the proof's download, so it is shown and timed as that stage. The wait is bounded by the SDK's own per-attempt idle timeout (a stalled
  // connection aborts and retries, as proving's own download does) and ends at once if the account locks, which then refuses here.
  if (circuitWarmup && !circuitsReady) {
    const warming = circuitWarmup;
    progress('proving');
    if (!account.expired.aborted) await new Promise<void>(resolve => {
      const stop = () => resolve();
      account.expired.addEventListener('abort', stop, { once: true });
      void warming.then(() => { account.expired.removeEventListener('abort', stop); resolve(); });
    });
    account.check();
  }
  const record = await account.journal.prepare({ ...recordOf(plan, expected), ...batchId ? { batchId } : {} });
  progress('claimed');
  let current = await account.journal.transition(record.id, 'AUTHORIZED');
  // A deposit's signature is on record before its signed bytes go anywhere: reconciliation can follow that transaction even if this tab
  // never hears back. Recovery still handles legacy records with multiple signatures.
  signing.onDeposit = async (bytes, transaction, validUntil) => {
    // The pinned program creates both accounts atomically with the deposit, even for its padding inputs.
    // These are already public inputs of the reviewed deposit. Do not query private spend inputs during recovery.
    const { parseTransaction, parseMessageV0 } = await import('@defi-workflow-engine/reference-compiler');
    const message = parseMessageV0(parseTransaction(transaction).message);
    const data = message.instructions.at(-1)!.data;
    const { pool } = await sdk.getShieldPoolPDAs(sdk.CLOAK_PROGRAM_ID, sdk.toAddress(privacyMint(plan.asset)));
    const markers = await Promise.all([361, 393].map(async offset => {
      const field = data.slice(offset, offset + 32);
      if (data.length !== 581 || !field.some(Boolean)) return refuse('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
      return (await getProgramDerivedAddress({ programAddress: kitAddress(sdk.CLOAK_PROGRAM_ID),
        seeds: [new TextEncoder().encode('nullifier'), getAddressEncoder().encode(kitAddress(pool)), field] }))[0];
    }));
    account.check();
    current = await account.journal.transition(record.id, 'SUBMITTED', { signature: getBase58Decoder().decode(bytes), depositEvidence: { markers, blockhash: message.blockhash }, ...validUntil ? { validUntil } : {},
      ...current.state === 'SUBMITTED' ? { code: RESIGNED } : {} });
  };
  // A spend is submitted by Cloak's relay once the wallet's message signature authenticates the request: the record leaves AUTHORIZED
  // before that signature goes anywhere, so an AUTHORIZED record always means that nothing signed has left this browser. A deposit's own
  // message signatures (the viewing-key registration, the risk quote) move no funds: its transaction signature is what is journaled.
  if (plan.kind !== 'deposit') signing.onMessage = async () => { current = await account.journal.transition(record.id, 'SUBMITTED'); };
  // Another reconciler (a Refresh, another tab or device) may move this record while the SDK works: its stored outcome wins.
  const settle = async (state: OperationRecord['state'], patch: Parameters<CloakAccount['journal']['transition']>[2]) => {
    try { return await account.journal.transition(record.id, state, patch); }
    catch (cause) {
      const stored = cause instanceof Error && cause.message === 'CLOAK_OPERATION_STATE_INVALID' ? (await account.journal.list()).find(entry => entry.id === record.id) : undefined;
      if (!stored) throw cause;
      return stored;
    }
  };
  let signature: string | undefined;
  try {
    report('registration');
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
    // An SDK settlement error can carry a relay signature even when its response was interrupted.
    // A counterparty-supplied signature alone cannot establish that this spend landed or failed.
    if (plan.kind !== 'deposit' && cause instanceof sdk.SettlementVerificationError && signing.message) {
      const hint = cause.signature && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(cause.signature) ? cause.signature : undefined;
      return settle('UNCERTAIN', { code: 'CLOAK_RELAY_UNVERIFIED', ...hint ? { signature: hint } : {} });
    }
    const message = cause instanceof Error ? cause.message : '';
    // Provably nothing sent: safe to release. Anything else may have moved funds and is left to reconciliation.
    const before = failedBeforeSubmission(plan.kind, plan.kind === 'deposit' ? signing.deposit : signing.message, message);
    // Relay error text alone cannot establish a finalized refund.
    // The code explains the state it is stored with. An unknown outcome is never explained by the refusal that interrupted it ("this
    // Review expired", "the wallet changed the transaction"); a lookup table that was signed for is mentioned, never "nothing happened".
    const own = cause instanceof CloakOperationError ? cause.message : signing.refusal;
    const refusal = own && own !== 'CLOAK_OUTCOME_UNKNOWN' ? own : preSignatureCode(cause, signing.message);
    const failureByStage: Partial<Record<ExecutionStage,string>> = {
      registration: 'CLOAK_REGISTRATION_FAILED', registering: 'CLOAK_REGISTRATION_FAILED', proving: 'CLOAK_PROOF_FAILED',
      building: 'CLOAK_PREPARATION_FAILED', quote: 'CLOAK_QUOTE_FAILED', validating: 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED',
    };
    // After the quote the SDK builds the transaction without a progress message: a failure there that is not the quote's
    // own error is a preparation failure (the text is only classified here, never stored or logged).
    const text = cause instanceof Error ? cause.message : '';
    if (execution.stage === 'quote' && !sdk.isRiskQuoteRefusal(cause) && !/\b(?:risk|range)[ -]?quote|quote\b/i.test(text)) failureByStage.quote = 'CLOAK_PREPARATION_FAILED';
    const reason = refusal === 'CLOAK_OPERATION_REFUSED' ? failureByStage[execution.stage] ?? refusal : refusal;
    const code = !before ? current.resigned ? RESIGNED : 'CLOAK_OUTCOME_UNKNOWN'
      : signing.table ? 'CLOAK_TABLE_SIGNED_DEPOSIT_NOT_SENT'
      : signing.returned && reason !== 'CLOAK_WALLET_CHANGED_TRANSACTION' ? 'CLOAK_SIGNED_NOT_SENT' : reason;
    return settle(before ? 'FAILED' : 'UNCERTAIN', { code });
  }
  if (plan.kind === 'deposit' && (!signing.deposit || !current.signature || current.signature !== signature))
    return settle('UNCERTAIN', { code: 'CLOAK_OUTCOME_UNKNOWN' });
  if (execution.stage !== 'settling' && execution.stage !== 'confirming') progress('submitted');
  const valid = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature ?? '');
  // A deposit is already SUBMITTED with the signature its wallet returned, and a spend since its wallet authenticated it; the SDK reports
  // the transaction that was confirmed (for a deposit signed more than once, that marks the record: journal `resigned`).
  const submitted = current.state === 'SUBMITTED' && (!valid || current.signature === signature) ? current
    : await settle('SUBMITTED', valid ? { signature: signature! } : {});
  if (execution.stage !== 'settling') progress('settling');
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
    if (record.state === state && (patch?.code === undefined || patch.code === record.code)) return record;
    // Decided from this snapshot: if the record meanwhile holds another signature (its wallet signed the deposit again), nothing is written.
    try { return await account.journal.transition(record.id, state, patch, { signature: record.signature, state: record.state }); }
    catch (cause) {
      if (!(cause instanceof Error) || cause.message !== 'CLOAK_OPERATION_STATE_INVALID') throw cause;
      const stored = (await account.journal.list()).find(entry => entry.id === record.id);
      if (!stored) throw cause;
      return stored;
    }
  };
  const rpc = cloakRpc(), signal = AbortSignal.any([account.expired, AbortSignal.timeout(Math.max(20_000, attempts * 3_000))]);
  const resigned = record.resigned === true || record.code === RESIGNED;
  if (record.code === 'CLOAK_RELAY_UNVERIFIED') return record;
  if (record.signature) {
    // Whether the last read answered, and answered that no node knows this transaction.
    let unknown = false;
    for (let attempt = 0; attempt < attempts; attempt++) {
      // A read that keeps failing leaves the record as it is (reconciled again later); it never decides an outcome.
      let status;
      unknown = false;
      try { [status] = (await retryRead(() => rpc.getSignatureStatuses([record.signature as never], { searchTransactionHistory: true }).send({ abortSignal: signal }), signal)).value; }
      catch { break; }
      unknown = status === null || status === undefined;
      // A deposit that was signed more than once: this signature failing (its nullifiers already exist) is what an earlier one landing
      // looks like. Only the note itself, or nothing, decides it.
      if (status?.confirmationStatus === 'finalized' && status.err && record.kind === 'deposit' && resigned) break;
      if (status?.confirmationStatus === 'finalized' && status.err) return move('FAILED', { code: 'CLOAK_TRANSACTION_FAILED' });
      if (status?.confirmationStatus === 'finalized' && status.err === null) {
        if (!record.depositEvidence) return move('FINALIZED');
        break;
      }
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 2_000));
      account.check();
    }
    // The recorded signature may be an earlier one of the same deposit: the note itself, in a verified scan, settles it.
    // Settled from the note: the recorded signature may not be the transaction that landed, and is not shown as if it were.
    if (record.kind === 'deposit' && record.expectedCommitment && scan?.unspent.has(record.expectedCommitment)) return move('FINALIZED', { code: FROM_NOTE });
    let absent = false;
    if (record.kind === 'deposit' && record.depositEvidence) {
      // Read both public marker accounts at a finalized slot at least as new as the expiry check.
      // A stale archive, a partial response, or a stale index never releases the deposit reservation.
      const evidence = record.depositEvidence;
      try {
        const epoch = await rpc.getEpochInfo({ commitment: 'finalized' }).send({ abortSignal: signal });
        const minContextSlot = epoch.absoluteSlot;
        const config = { commitment: 'finalized' as const, minContextSlot };
        const markers = await rpc.getMultipleAccounts(evidence.markers.map(key => sdk.toAddress(key)),
          { ...config, encoding: 'base64' }).send({ abortSignal: signal });
        if (markers.value.length === 2 && markers.context.slot >= minContextSlot) {
          if (markers.value.every(marker => marker?.owner === sdk.CLOAK_PROGRAM_ID && !marker.executable))
            return move('FINALIZED', { code: FROM_NOTE });
          if (unknown && !resigned && record.validUntil && epoch.blockHeight > BigInt(record.validUntil) &&
              markers.value.every(marker => marker === null)) {
            const validity = await rpc.isBlockhashValid(evidence.blockhash as never, config).send({ abortSignal: signal });
            absent = validity.value === false && validity.context.slot >= minContextSlot;
          }
        }
      } catch { /* A missing observation never proves an outcome. */ }
    }
    if (resigned) return move('UNCERTAIN', { code: RESIGNED });
    // BUILD-PRIVACY-010: a deposit whose only transaction can no longer land ends "Not executed" instead of staying open for good. Two
    // readings, never one: first the finalized chain is past the transaction's bound while no node knows it (marked EXPIRING); then a
    // verified scan STARTED after that mark still lacks the note and the transaction is still unknown. Signed once only: with a second
    // signature the recorded transaction is not the only one that could have landed.
    if (record.kind === 'deposit' && unknown && record.validUntil && record.expectedCommitment) {
      if (absent && record.code === EXPIRING && scan && scan.at > record.updatedAt + EXPIRY_SETTLE_MS) return move('FAILED', { code: 'CLOAK_DEPOSIT_EXPIRED' });
      if (record.code !== EXPIRING) {
        let finalized: number | undefined;
        try { finalized = Number(await retryRead(() => rpc.getBlockHeight({ commitment: 'finalized' }).send({ abortSignal: signal }), signal)); } catch { finalized = undefined; }
        if (finalized !== undefined && finalized > record.validUntil) return move('UNCERTAIN', { code: EXPIRING });
      } else return record;
    }
    return move('UNCERTAIN', { code: 'CLOAK_FINALITY_PENDING' });
  }
  if (record.state === 'AUTHORIZED') {
    if (record.expectedCommitment && scan?.unspent.has(record.expectedCommitment)) return move('FINALIZED', { code: FROM_NOTE });
    // BUILD-PRIVACY-010: a guarded record that is still AUTHORIZED had nothing signed leave the browser (see `Signing`), and after the
    // Review's deadline nothing can be signed for it any more: a closed tab, a reload or a lock during proving or at the wallet prompt
    // ends "Not executed" and releases what it reserved, instead of blocking the same payment for good. The margin covers another device
    // of this account whose clock differs; its late journal write would then be refused and its signature never released.
    if (record.guarded && scan && Date.now() > record.createdAt + REVIEW_TTL_MS + ABANDONED_MARGIN_MS) return move('FAILED', { code: 'CLOAK_NOT_SIGNED' });
    // A concurrent tab or device may still be waiting for its wallet. Never overwrite its in-flight authorization.
    return record;
  }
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
  for (const record of await account.journal.open()) {
    // A spend the wallet has just authenticated is still with the relay in the tab that runs it: its outcome is that tab's to record.
    if (record.state === 'SUBMITTED' && !record.signature && Date.now() < record.updatedAt + ABANDONED_MARGIN_MS) { results.push(record); continue; }
    results.push(await reconcileOperation(account, record, scan, 1));
  }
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
