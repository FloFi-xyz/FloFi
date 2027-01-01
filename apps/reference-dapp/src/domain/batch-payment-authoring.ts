// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): authoring of the canonical Batch Payment (`asset.transfer.batch`): one source wallet, one EVM
 * mainnet, one asset (native ETH or a catalog ERC-20), several explicit recipients, each its own exact amount. The same authoring serves the Canvas card,
 * the chat, MCP, the channels and the Developer API (through the engine's `ADD_BATCH_PAYMENT` command).
 *
 * Each payment is exactly one transfer of the network's own transfer profile (`batchPaymentLegs`): the execution is those transfers, as one atomic
 * wallet authorization. Amounts are exact decimal strings turned into integer base units here (never floats); the total is their exact integer sum.
 * A Stock Token is refused (FloFi's atomic batches never carry one), as are a network whose transfer profile pays no explicit recipient, the zero
 * address, a duplicate recipient and an amount that is zero or above the profile's per-transfer maximum.
 *
 * BUILD-FLOFI-ADMIN-ANALYTICS-AND-SOLANA-BATCH-001 (WS02, KAN-20): the same card, chat, MCP and channels author a Solana mainnet-beta Batch Payment
 * (SOL, USDC, USDT or BRS of the verified Solana transfer registry, by symbol only) as a dispatched branch: every EVM function keeps its exact behavior and
 * refusal order. Solana recipients are base58 Ed25519 wallet keys kept exactly as written (never trimmed inside, never lower-cased: two spellings that
 * differ in letter case are two different keys), never a program, sysvar or the asset's mint, and the batch executes as ONE owner-signed transaction.
 *
 * BUILD-BITCOIN-WALLET-005 (P04): a third dispatched branch, native BTC on Bitcoin Mainnet: explicit Bitcoin addresses in their canonical form, amounts in
 * BTC turned into exact satoshis (never under the dust limit of the address), paid by ONE owner-signed transaction with one output per payment. It never
 * has legs: the whole batch is one operation of the `bitcoin-transfer` flow.
 */
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS, createBatchPaymentNode, isBatchPaymentNode, readBatchPaymentNode, batchPaymentTotal,
  createSolanaBatchPaymentNode, isSolanaBatchPaymentNode, readSolanaBatchPaymentNode, solanaBatchPaymentTotal, SOLANA_BATCH_PAYMENT_RESERVED_RECIPIENTS,
  createBitcoinBatchPaymentNode, isBitcoinBatchPaymentNode, readBitcoinBatchPaymentNode, bitcoinBatchPaymentTotal, BITCOIN_CORE_DUST_SATOSHIS, BITCOIN_MAINNET, parseBitcoinAddress,
  type BatchPaymentFields, type BitcoinBatchPaymentFields, type SemanticWorkflow, type SolanaBatchPaymentFields } from '@defi-workflow-engine/workflow-contracts';
import { formatAssetAmount, isChecksumAddress, parseAssetAmount, SOLANA_MAINNET_TRANSFER, transferAllowsRecipients, transferAllowsTokens, transferEnvironment,
  networkExecutes, type SolanaTransferAsset } from '@defi-workflow-engine/action-registry';
import { authoringAssetSymbol, declaredNetworkSymbols, resolveNetworkAsset } from './asset-catalogs';
import { formatBtc, MAX_BITCOIN_SATS, parseBitcoinAmount } from './bitcoin-amount';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';
import { ownDeclaration } from './node-declaration';
import { RECIPIENT_FORMATS } from './recipient-address';
import {  parseTransferAmount, transferProfileFor, TRANSFER_NETWORKS, type EvmTransferNetwork, type RobinhoodTransferInput } from './robinhood-transfer-authoring';
import { nativeUnitOf, nativeCoinOf } from './network-registry';

type Node = SemanticWorkflow['nodes'][number];
export { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS };
/** The networks a Batch Payment may name: the EVM mainnets that pay explicit recipients, Solana mainnet-beta and Bitcoin Mainnet (never a testnet, never Devnet). */
export type BatchPaymentNetwork = EvmTransferNetwork | 'Solana' | 'Bitcoin';
export const BATCH_PAYMENT_SOLANA_NETWORK = 'Solana' as const;
export const BATCH_PAYMENT_BITCOIN_NETWORK = 'Bitcoin' as const;
/** The EVM mainnet transfer profiles that pay explicit recipients, where a batch is certified too: the networks of code that must stay EVM. */
export const BATCH_PAYMENT_EVM_NETWORKS: readonly EvmTransferNetwork[] = Object.freeze((Object.keys(TRANSFER_NETWORKS) as EvmTransferNetwork[]).filter(network => {
  const profile = TRANSFER_NETWORKS[network];
  return profile !== undefined && transferEnvironment(profile) === 'MAINNET' && transferAllowsRecipients(profile) && networkExecutes(profile.chain, 'asset.transfer.batch');
}));
/** Every Batch Payment network: the EVM ones in their order, then Solana, then Bitcoin. */
export const BATCH_PAYMENT_NETWORKS: readonly BatchPaymentNetwork[] = Object.freeze([...BATCH_PAYMENT_EVM_NETWORKS, BATCH_PAYMENT_SOLANA_NETWORK, BATCH_PAYMENT_BITCOIN_NETWORK]);
export type BatchPaymentLineInput = { readonly recipient: string; readonly amount: string };
/**
 * `asset`: 'ETH' or a symbol / whole name of the network's validated catalog (EVM), SOL, USDC, USDT or BRS (Solana), or BTC (Bitcoin); amounts are decimal
 * strings in that asset.
 */
export type BatchPaymentInput = { readonly network: BatchPaymentNetwork; readonly asset: string; readonly payments: readonly BatchPaymentLineInput[] };
/** The assets a Solana Batch Payment pays: exactly the verified mainnet transfer registry, by symbol (SOL, USDC, USDT, BRS). */
export const SOLANA_BATCH_PAYMENT_ASSETS: readonly string[] = Object.freeze(SOLANA_MAINNET_TRANSFER.assets.map(a => a.symbol));
/** A registry asset by its symbol only (never a mint, never a Token-2022 or Devnet token); null for anything else. */
const solanaBatchAsset = (asset: unknown): SolanaTransferAsset | null => typeof asset === 'string'
  ? SOLANA_MAINNET_TRANSFER.assets.find(a => a.symbol.toUpperCase() === asset.trim().toUpperCase()) ?? null : null;
const SOLANA_PROGRAMS: readonly string[] = Object.freeze(Object.values(SOLANA_MAINNET_TRANSFER.programs));
const U64 = 1n << 64n;
/**
 * Why a Solana recipient cannot be paid, or null: not a base58 Ed25519 wallet key (also any 0x address; never corrected), a program, sysvar, native
 * mint or the asset's own mint (most of them ARE curve points, so the on-curve check alone does not exclude them), or the paying wallet itself (only
 * where the owner is known: the card and the Review). Exact strings: base58 is case-sensitive.
 */
export function solanaBatchRecipientIssue(value: unknown, mint: string | null, owner?: string | null): string | null {
  if (typeof value !== 'string' || RECIPIENT_FORMATS.solana!.normalize(value) === null) return 'BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID';
  if (SOLANA_BATCH_PAYMENT_RESERVED_RECIPIENTS.includes(value) || value === mint || SOLANA_PROGRAMS.includes(value)) return 'BATCH_PAYMENT_SOLANA_RECIPIENT_RESERVED';
  if (owner && value === owner) return 'BATCH_PAYMENT_RECIPIENT_IS_SENDER';
  return null;
}
/** Bitcoin pays exactly one asset: native BTC (never a wrapped or synthetic one). */
const BITCOIN_BATCH_ASSETS: readonly string[] = Object.freeze(['BTC']);
/** Why a Bitcoin payment cannot be sent, or null: the first problem of its address or of its amount (exact satoshis, at least the address's dust limit). */
function bitcoinPaymentIssue(payment: BatchPaymentLineInput | undefined): { readonly field: 'recipient' | 'amount'; readonly code: string } | null {
  const recipient = parseBitcoinAddress(payment?.recipient);
  if (!recipient) return { field: 'recipient', code: 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID' };
  const sats = parseBitcoinAmount(String(payment!.amount), 'BTC');
  if (!sats) return { field: 'amount', code: tooPrecise(payment!.amount, 8) ? 'BATCH_PAYMENT_AMOUNT_TOO_PRECISE' : 'BATCH_PAYMENT_AMOUNT_INVALID' };
  return BigInt(sats) < BigInt(BITCOIN_CORE_DUST_SATOSHIS[recipient.type]) ? { field: 'amount', code: 'BATCH_PAYMENT_BITCOIN_AMOUNT_DUST' } : null;
}
const RECIPIENT = /^0x[0-9a-fA-F]{40}$/;
/** EIP-55, the Send card's rule: a single-case address carries no checksum; a mixed-case one must be its exact checksum encoding (a mistyped letter fails). */
export function batchRecipientValid(value: unknown): value is string {
  if (typeof value !== 'string' || !RECIPIENT.test(value)) return false;
  const body = value.slice(2);
  return body === body.toLowerCase() || body === body.toUpperCase() || isChecksumAddress(value);
}
const DECIMAL = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
/** A well-formed decimal with more fraction digits than the asset has (named, never "enter a positive amount"). */
const tooPrecise = (value: unknown, decimals: number) => typeof value === 'string' && (DECIMAL.exec(value)?.[2]?.length ?? 0) > decimals;
/** A well-formed amount of the network's own coin above its per-payment maximum. */
function aboveNativeMaximum(value: unknown, maximumWei: bigint, decimals: number): boolean {
  const m = typeof value === 'string' ? DECIMAL.exec(value) : null;
  if (!m || (m[2]?.length ?? 0) > decimals) return false;
  return BigInt(m[1]! + (m[2] ?? '').padEnd(decimals, '0')) > maximumWei;
}

/** The canonical node of a Batch Payment input, or a closed refusal. */
export function createAuthoredBatchPayment(nodeId: string, input: BatchPaymentInput): Node {
  if (!input || typeof input !== 'object' || !Array.isArray(input.payments)) throw new Error('BATCH_PAYMENT_FIELDS_INVALID');
  if (input.network === BATCH_PAYMENT_SOLANA_NETWORK) return createAuthoredSolanaBatchPayment(nodeId, input);
  if (input.network === BATCH_PAYMENT_BITCOIN_NETWORK) return createAuthoredBitcoinBatchPayment(nodeId, input);
  if (!(BATCH_PAYMENT_EVM_NETWORKS as readonly string[]).includes(input.network)) throw new Error('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
  if (input.payments.length < BATCH_PAYMENT_MIN_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_FEW_RECIPIENTS');
  if (input.payments.length > BATCH_PAYMENT_MAX_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_MANY_RECIPIENTS');
  const profile = transferProfileFor(input.network as EvmTransferNetwork);
  const recipients = input.payments.map(p => {
    if (!p || !batchRecipientValid(p.recipient)) throw new Error('BATCH_PAYMENT_RECIPIENT_INVALID');
    return p.recipient.toLowerCase();
  });
  const symbol = authoringAssetSymbol(profile.chain, input.asset);
  if (symbol === nativeCoinOf(profile.chain)?.symbol) {
    const payments = input.payments.map((p, i) => {
      let amount: string;
      try { amount = parseTransferAmount(p.amount, profile); }
      catch { throw new Error(aboveNativeMaximum(p.amount, BigInt(profile.maximumValueWei), nativeUnitOf(profile.chain).decimals) ? 'BATCH_PAYMENT_AMOUNT_ABOVE_MAXIMUM' : 'BATCH_PAYMENT_AMOUNT_INVALID'); }
      return { recipient: recipients[i]!, amount };
    });
    return createBatchPaymentNode(nodeId, { chain: profile.chain, asset: { kind: 'NATIVE' }, payments });
  }
  if (!transferAllowsTokens(profile)) throw new Error('BATCH_PAYMENT_TOKEN_UNSUPPORTED');
  const token = resolveNetworkAsset(profile.chain, { symbol });
  if (!token) throw new Error('ASSET_CATALOG_UNAVAILABLE');
  if (token.kind !== 'ERC20') throw new Error('BATCH_PAYMENT_ASSET_UNSUPPORTED');
  // A Stock Token is paid only through its own transfer flow: FloFi's atomic batches never carry one.
  if (token.stock || (token as { assetClass?: string }).assetClass === 'STOCK_TOKEN') throw new Error('BATCH_PAYMENT_ASSET_UNSUPPORTED');
  const payments = input.payments.map((p, i) => {
    let amount: string;
    try { amount = parseAssetAmount(p.amount, token.decimals); }
    catch { throw new Error(tooPrecise(p.amount, token.decimals) ? 'BATCH_PAYMENT_AMOUNT_TOO_PRECISE' : 'BATCH_PAYMENT_AMOUNT_INVALID'); }
    if (!/^[1-9][0-9]*$/.test(amount)) throw new Error('BATCH_PAYMENT_AMOUNT_INVALID');
    return { recipient: recipients[i]!, amount };
  });
  return createBatchPaymentNode(nodeId, { chain: profile.chain, asset: { kind: 'TOKEN', address: token.address!, decimals: token.decimals, officialId: null }, payments });
}
/**
 * KAN-20: the canonical node of a Solana Batch Payment input, or a closed refusal (count, asset, recipients, exact duplicates, amounts, u64 total, in
 * that order). Recipients are passed VERBATIM; amounts are exact decimal strings turned into integer base units (never rounded, never floats). The
 * input is owner-free (the IR never names the paying wallet): a self-send is refused where the owner is known (card, Review, compiler).
 */
function createAuthoredSolanaBatchPayment(nodeId: string, input: BatchPaymentInput): Node {
  if (input.payments.length < BATCH_PAYMENT_MIN_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_FEW_RECIPIENTS');
  if (input.payments.length > BATCH_PAYMENT_MAX_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_MANY_RECIPIENTS');
  const known = solanaBatchAsset(input.asset);
  if (!known) throw new Error('BATCH_PAYMENT_ASSET_UNSUPPORTED');
  for (const p of input.payments) {
    const issue = solanaBatchRecipientIssue(p?.recipient, known.mint);
    if (issue) throw new Error(issue);
  }
  // Exact string: two spellings that differ only in letter case are two different keys (both accepted when both are valid wallets).
  if (new Set(input.payments.map(p => p.recipient)).size !== input.payments.length) throw new Error('BATCH_PAYMENT_DUPLICATE_RECIPIENT');
  const payments = input.payments.map(p => {
    try { return { recipient: p.recipient, amount: parseTokenAmount(p.amount, known.decimals) }; }
    catch (cause) { throw new Error(cause instanceof Error && cause.message === 'AMOUNT_PRECISION' ? 'BATCH_PAYMENT_AMOUNT_TOO_PRECISE' : 'BATCH_PAYMENT_AMOUNT_INVALID', { cause }); }
  });
  // u64 lamports / token base units, exact BigInt (never rounded): each amount and the total.
  let total = 0n;
  for (const p of payments) {
    total += BigInt(p.amount);
    if (BigInt(p.amount) >= U64 || total >= U64) throw new Error('BATCH_PAYMENT_TOTAL_OUT_OF_RANGE');
  }
  return createSolanaBatchPaymentNode(nodeId, { chain: SOLANA_MAINNET_TRANSFER.chain, payments, asset: known.program === 'native' ? { kind: 'NATIVE' }
    : { kind: 'SPL_TOKEN', mint: known.mint!, decimals: known.decimals, program: known.program } });
}

/**
 * BUILD-BITCOIN-WALLET-005 (P04): the canonical node of a Bitcoin Batch Payment input, or a closed refusal (count, asset, each recipient and amount, an
 * address named twice, the total). Addresses are stored in their canonical form (Bech32 has one spelling; Base58 is case-sensitive).
 */
function createAuthoredBitcoinBatchPayment(nodeId: string, input: BatchPaymentInput): Node {
  if (input.payments.length < BATCH_PAYMENT_MIN_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_FEW_RECIPIENTS');
  if (input.payments.length > BATCH_PAYMENT_MAX_RECIPIENTS) throw new Error('BATCH_PAYMENT_TOO_MANY_RECIPIENTS');
  if (typeof input.asset !== 'string' || input.asset.trim().toUpperCase() !== 'BTC') throw new Error('BATCH_PAYMENT_ASSET_UNSUPPORTED');
  const payments = input.payments.map(p => {
    const issue = bitcoinPaymentIssue(p);
    if (issue) throw new Error(issue.code);
    return { recipient: parseBitcoinAddress(p.recipient)!.address, amount: parseBitcoinAmount(p.amount, 'BTC')! };
  });
  // The duplicate and total rules are the contract's own.
  return createBitcoinBatchPaymentNode(nodeId, payments);
}

/** The neutral label of a token the network's catalog does not resolve (yet): presentation only, never a symbol FloFi authors with. */
export const UNRESOLVED_BATCH_ASSET = 'Token';
/** The Batch Payment a node declares, for presentation and parity (decimal amounts, the asset's catalog symbol); null for any other node. */
export type BatchPaymentDetails = BatchPaymentInput & { readonly fields: BatchPaymentFields | SolanaBatchPaymentFields | BitcoinBatchPaymentFields; readonly total: string; readonly decimals: number };
export function batchPaymentDetails(node: Node): BatchPaymentDetails | null {
  node = ownDeclaration(node);
  if (!isBatchPaymentNode(node)) return null;
  if (isSolanaBatchPaymentNode(node)) return solanaBatchPaymentDetails(node);
  if (isBitcoinBatchPaymentNode(node)) return bitcoinBatchPaymentDetails(node);
  try {
    const fields = readBatchPaymentNode({ ...node, dependencies: [] });
    const network = (Object.keys(TRANSFER_NETWORKS) as EvmTransferNetwork[]).find(name => TRANSFER_NETWORKS[name]?.chain === fields.chain);
    if (!network) return null;
    if (fields.asset.kind === 'NATIVE') { const coin = nativeCoinOf(fields.chain)!; return { network, asset: coin.symbol, fields, decimals: coin.decimals, total: formatAssetAmount(batchPaymentTotal(fields.payments).toString(), coin.decimals),
      payments: fields.payments.map(p => ({ recipient: p.recipient, amount: formatAssetAmount(p.amount, coin.decimals) })) }; }
    const { address, decimals } = fields.asset;
    const token = resolveNetworkAsset(fields.chain, { address });
    // Presentation only: an unresolved asset keeps a neutral label rather than a guessed symbol.
    return { network, asset: token?.symbol ?? UNRESOLVED_BATCH_ASSET, fields, decimals, total: formatAssetAmount(batchPaymentTotal(fields.payments).toString(), decimals),
      payments: fields.payments.map(p => ({ recipient: p.recipient, amount: formatAssetAmount(p.amount, decimals) })) };
  } catch { return null; }
}
/** KAN-20: a Solana mainnet batch of a registry asset (the same mint, decimals and program); null otherwise (never a neutral label for an unknown mint). */
function solanaBatchPaymentDetails(node: Node): BatchPaymentDetails | null {
  try {
    const fields = readSolanaBatchPaymentNode({ ...node, dependencies: [] });
    if (fields.chain !== SOLANA_MAINNET_TRANSFER.chain) return null;
    const { asset } = fields;
    const known = asset.kind === 'NATIVE' ? SOLANA_MAINNET_TRANSFER.assets.find(a => a.program === 'native')
      : SOLANA_MAINNET_TRANSFER.assets.find(a => a.mint === asset.mint && a.decimals === asset.decimals && a.program === asset.program);
    if (!known) return null;
    return { network: BATCH_PAYMENT_SOLANA_NETWORK, asset: known.symbol, fields, decimals: known.decimals,
      total: formatTokenAmount(solanaBatchPaymentTotal(fields.payments).toString(), known.decimals),
      payments: fields.payments.map(p => ({ recipient: p.recipient, amount: formatTokenAmount(p.amount, known.decimals) })) };
  } catch { return null; }
}
/** BUILD-BITCOIN-WALLET-005 (P04): a native BTC batch, amounts and total in BTC. */
function bitcoinBatchPaymentDetails(node: Node): BatchPaymentDetails | null {
  try {
    const fields = readBitcoinBatchPaymentNode({ ...node, dependencies: [] });
    return { network: BATCH_PAYMENT_BITCOIN_NETWORK, asset: 'BTC', fields, decimals: 8, total: formatBtc(bitcoinBatchPaymentTotal(fields.payments)),
      payments: fields.payments.map(p => ({ recipient: p.recipient, amount: formatBtc(p.amount) })) };
  } catch { return null; }
}

/**
 * The ordered transfer legs of a Batch Payment: payment i is exactly the transfer `{network, asset, amount_i, recipient_i}` (the same authoring
 * input a single Send card has), so each leg composes to the existing verified transfer declaration of that network.
 */
export function batchPaymentLegs(input: BatchPaymentInput): readonly RobinhoodTransferInput[] {
  // A base58 recipient is case-sensitive: lower-casing it would name another key (or none).
  return input.payments.map(p => ({ network: input.network, asset: input.asset, amount: p.amount,
    recipient: input.network === BATCH_PAYMENT_SOLANA_NETWORK || input.network === BATCH_PAYMENT_BITCOIN_NETWORK ? p.recipient : p.recipient.toLowerCase() }));
}

/**
 * The Canvas card's asset choices on a Batch Payment network: its native coin, then the network's declared catalog ERC-20s that are not Stock Tokens
 * (presentation shortcuts only: whatever is chosen is still resolved and validated by `createAuthoredBatchPayment`).
 */
export function batchPaymentAssetOptions(network: BatchPaymentNetwork): readonly string[] {
  // KAN-20: Solana pays exactly the verified registry assets (SOL, USDC, USDT, BRS), never a catalog or a typed mint.
  if (network === BATCH_PAYMENT_SOLANA_NETWORK) return SOLANA_BATCH_PAYMENT_ASSETS;
  if (network === BATCH_PAYMENT_BITCOIN_NETWORK) return BITCOIN_BATCH_ASSETS;
  const profile = TRANSFER_NETWORKS[network];
  if (!profile || !(BATCH_PAYMENT_EVM_NETWORKS as readonly string[]).includes(network)) return [];
  const tokens = transferAllowsTokens(profile) ? declaredNetworkSymbols(profile.chain).filter(symbol => {
    const asset = resolveNetworkAsset(profile.chain, { symbol });
    return asset?.kind === 'ERC20' && !asset.stock;
  }) : [];
  return [nativeUnitOf(profile.chain).symbol, ...new Set(tokens)];
}
/**
 * FE-BATCH-07: the card's Asset choices always include the draft's own asset (a catalog token outside the shortcuts, or the neutral label while
 * the catalog loads), so the select never shows another asset (ETH) than the one the draft pays. An empty asset (none chosen yet) adds nothing.
 */
export function batchPaymentAssetChoices(network: BatchPaymentNetwork, current: string): readonly string[] {
  const options = batchPaymentAssetOptions(network);
  // KAN-20: Solana never advertises an asset it does not pay (its options are fixed; nothing loads). Nor does Bitcoin.
  if (network === BATCH_PAYMENT_SOLANA_NETWORK || network === BATCH_PAYMENT_BITCOIN_NETWORK) return options;
  return current && !options.includes(current) ? [...options, current] : options;
}
/**
 * FE-BATCH-07: a network change keeps the asset only where the new network offers it; otherwise the asset is cleared (never silently ETH: the amounts
 * typed for one asset are never carried over to another), and the card asks the person to choose one. A network that pays exactly one asset (Bitcoin) has
 * it chosen: there is nothing to ask, and the amounts typed for another asset are cleared.
 */
export function batchPaymentNetworkChange(draft: BatchPaymentInput, network: BatchPaymentNetwork): BatchPaymentInput {
  const options = batchPaymentAssetOptions(network);
  if (options.length === 1 && draft.asset !== options[0]) return { network, asset: options[0]!, payments: draft.payments.map(p => ({ ...p, amount: '' })) };
  return { ...draft, network, asset: draft.asset && options.includes(draft.asset) ? draft.asset : '' };
}
/** The chain of a Batch Payment network name (its catalog is what the card's asset choices and amounts resolve against); null for any other name. */
export function batchPaymentChain(network: string): string | null {
  if (network === BATCH_PAYMENT_SOLANA_NETWORK) return SOLANA_MAINNET_TRANSFER.chain;
  if (network === BATCH_PAYMENT_BITCOIN_NETWORK) return BITCOIN_MAINNET;
  return (BATCH_PAYMENT_EVM_NETWORKS as readonly string[]).includes(network) ? TRANSFER_NETWORKS[network as EvmTransferNetwork]?.chain ?? null : null;
}
/** A new card's draft: Base (else the first Batch Payment network), USDC where offered (else the first choice), two empty recipients. */
export function defaultBatchPaymentDraft(): BatchPaymentInput {
  const network = BATCH_PAYMENT_EVM_NETWORKS.includes('Base' as EvmTransferNetwork) ? 'Base' as EvmTransferNetwork : BATCH_PAYMENT_EVM_NETWORKS[0]!;
  const assets = batchPaymentAssetOptions(network);
  return { network, asset: assets.includes('USDC') ? 'USDC' : assets[0] ?? 'ETH',
    payments: Array.from({ length: BATCH_PAYMENT_MIN_RECIPIENTS }, () => ({ recipient: '', amount: '' })) };
}
/** FE-BATCH-09: the exact values Apply submits (each recipient and amount trimmed); the card validates these same values. */
export function normalizeBatchPaymentDraft(input: BatchPaymentInput): BatchPaymentInput {
  return { network: input.network, asset: typeof input.asset === 'string' ? input.asset.trim() : input.asset,
    payments: Array.isArray(input.payments) ? input.payments.map(p => ({ recipient: typeof p?.recipient === 'string' ? p.recipient.trim() : p?.recipient, amount: typeof p?.amount === 'string' ? p.amount.trim() : p?.amount })) : input.payments };
}
/**
 * The saved Batch Payment of a node as the card's draft input (decimal amounts, the catalog symbol) and `key`, its own declaration (chain, asset,
 * every recipient and base-unit amount): a draft edits exactly that declaration and is dropped once the node no longer declares it (an undo, a chat
 * edit, a removed step). The key ignores the catalog label and the node's links, so a catalog loading or a new connection never drops a draft.
 */
export function savedBatchPayment(node: { readonly nodeId: string; readonly actionType: string } | undefined): { readonly input: BatchPaymentInput; readonly key: string } | null {
  const details = node ? batchPaymentDetails(node as Node) : null;
  return details ? { input: { network: details.network, asset: details.asset, payments: details.payments }, key: JSON.stringify(details.fields) } : null;
}

/**
 * A draft of a saved step started while the network's catalog did not name the step's token yet (`UNRESOLVED_BATCH_ASSET`) pays that same token once
 * the catalog names it (the same network: the same step's asset); any other draft is returned as it is.
 */
export function batchDraftWithSavedAsset(draft: BatchPaymentInput, saved: BatchPaymentInput): BatchPaymentInput {
  return draft.asset === UNRESOLVED_BATCH_ASSET && saved.asset !== UNRESOLVED_BATCH_ASSET && draft.network === saved.network ? { ...draft, asset: saved.asset } : draft;
}

/**
 * The asset a draft pays, resolved as `createAuthoredBatchPayment` resolves it (native ETH, or a catalog ERC-20 that is not a Stock Token; on Solana a
 * registry asset by symbol, with its mint for the reserved-recipient rule); null otherwise.
 */
type DraftAsset = { readonly native: true; readonly profile: ReturnType<typeof transferProfileFor> } | { readonly native: false; readonly solana?: false; readonly decimals: number }
  | { readonly native: false; readonly solana: true; readonly decimals: number; readonly mint: string | null }
  | { readonly native: false; readonly solana?: false; readonly bitcoin: true; readonly decimals: 8 };
function draftAsset(input: BatchPaymentInput): DraftAsset | null {
  if (input && input.network === BATCH_PAYMENT_SOLANA_NETWORK) {
    const known = input.asset ? solanaBatchAsset(input.asset) : null;
    return known ? { native: false, solana: true, decimals: known.decimals, mint: known.mint } : null;
  }
  if (input && input.network === BATCH_PAYMENT_BITCOIN_NETWORK) return input.asset === 'BTC' ? { native: false, bitcoin: true, decimals: 8 } : null;
  if (!input || !(BATCH_PAYMENT_EVM_NETWORKS as readonly string[]).includes(input.network) || typeof input.asset !== 'string' || !input.asset) return null;
  try {
    const profile = transferProfileFor(input.network as EvmTransferNetwork), symbol = authoringAssetSymbol(profile.chain, input.asset);
    if (symbol === nativeCoinOf(profile.chain)?.symbol) return { native: true, profile };
    if (!transferAllowsTokens(profile)) return null;
    const token = resolveNetworkAsset(profile.chain, { symbol });
    if (!token || token.kind !== 'ERC20' || token.stock || (token as { assetClass?: string }).assetClass === 'STOCK_TOKEN') return null;
    return { native: false, decimals: token.decimals };
  } catch { return null; }
}
const isBitcoinDraft = (asset: DraftAsset) => 'bitcoin' in asset && asset.bitcoin === true;
/** One amount in the asset's base units (positive, within the network's per-payment ETH maximum); null when it is not a valid amount. */
function draftUnits(asset: DraftAsset, amount: unknown): bigint | null {
  if (typeof amount !== 'string') return null;
  try {
    if (!asset.native && asset.solana) {
      // KAN-20: the exact base units (never rounded); a Solana amount is a u64.
      const units = BigInt(parseTokenAmount(amount, asset.decimals));
      return units < U64 ? units : null;
    }
    if (isBitcoinDraft(asset)) { const sats = parseBitcoinAmount(amount, 'BTC'); return sats ? BigInt(sats) : null; }
    const units = asset.native ? parseTransferAmount(amount, asset.profile) : parseAssetAmount(amount, asset.decimals);
    return /^[1-9][0-9]*$/.test(units) ? BigInt(units) : null;
  } catch { return null; }
}
/**
 * FE-BATCH-11: the exact total of a draft's amounts (decimal, in the asset), whatever its recipients say: null until every amount is a valid amount
 * of a resolved asset. An exact integer sum of base units, formatted as `batchPaymentDetails` formats a saved step's total; never a float.
 */
export function batchPaymentDraftTotal(input: BatchPaymentInput): string | null {
  const normalized = normalizeBatchPaymentDraft(input), asset = draftAsset(normalized);
  if (!asset || !Array.isArray(normalized.payments) || !normalized.payments.length) return null;
  let total = 0n;
  for (const p of normalized.payments) {
    const units = draftUnits(asset, p?.amount);
    if (units === null) return null;
    total += units;
  }
  if (!asset.native && asset.solana) return total < U64 ? formatTokenAmount(total.toString(), asset.decimals) : null;
  if (isBitcoinDraft(asset)) return total <= MAX_BITCOIN_SATS ? formatBtc(total) : null;
  return formatAssetAmount(total.toString(), asset.native ? nativeUnitOf(asset.profile.chain).decimals : asset.decimals);
}
const RESERVED_RECIPIENT = /^0x0{37}[0-9a-f]{3}$/;
/**
 * FE-BATCH-10: which fields of each row are not valid yet (for `aria-invalid`): a recipient that is missing, not a valid (checksummed) address, a
 * reserved address or repeated in another row; an amount that is missing or not a valid amount of the resolved asset (unknown while no asset
 * resolves). Presentation only: Apply still runs the full check.
 */
function draftRowIssues(input: BatchPaymentInput, owner?: string | null): readonly BatchPaymentRowIssue[] {
  if (!Array.isArray(input?.payments)) return [];
  const asset = draftAsset(input), seen = new Map<string, number>();
  if (input.network === BATCH_PAYMENT_SOLANA_NETWORK) {
    // KAN-20: base58 is case-sensitive: rows are compared by the exact recipient (never lower-cased).
    const mint = asset && !asset.native && asset.solana ? asset.mint : null;
    for (const p of input.payments) if (typeof p?.recipient === 'string' && p.recipient) seen.set(p.recipient, (seen.get(p.recipient) ?? 0) + 1);
    return input.payments.map(p => {
      const recipient = typeof p?.recipient === 'string' ? p.recipient : '';
      return { recipient: solanaBatchRecipientIssue(recipient, mint, owner) !== null || (seen.get(recipient) ?? 0) > 1,
        amount: asset ? draftUnits(asset, p?.amount) === null : false };
    });
  }
  if (input.network === BATCH_PAYMENT_BITCOIN_NETWORK) {
    // Compared in canonical form (Bech32 may be typed in capitals; Base58 is case-sensitive).
    const canonical = input.payments.map(p => parseBitcoinAddress(p?.recipient)?.address ?? null);
    for (const address of canonical) if (address) seen.set(address, (seen.get(address) ?? 0) + 1);
    return input.payments.map((p, index) => ({ recipient: canonical[index] === null || (seen.get(canonical[index]!) ?? 0) > 1,
      amount: asset ? canonical[index] ? bitcoinPaymentIssue(p) !== null : draftUnits(asset, p?.amount) === null : false }));
  }
  for (const p of input.payments) if (typeof p?.recipient === 'string' && p.recipient) seen.set(p.recipient.toLowerCase(), (seen.get(p.recipient.toLowerCase()) ?? 0) + 1);
  return input.payments.map(p => {
    const recipient = typeof p?.recipient === 'string' ? p.recipient : '';
    return { recipient: !batchRecipientValid(recipient) || RESERVED_RECIPIENT.test(recipient.toLowerCase()) || (seen.get(recipient.toLowerCase()) ?? 0) > 1,
      amount: asset ? draftUnits(asset, p?.amount) === null : false };
  });
}

/** One row's fields that are not valid yet (true: invalid). */
export type BatchPaymentRowIssue = { readonly recipient: boolean; readonly amount: boolean };
/**
 * What the Canvas card shows about its draft (FE-BATCH-09: always the trimmed values Apply submits): the exact total (FE-BATCH-11: whenever every amount
 * is valid, whatever the recipients say), the count, one plain-words problem and, while the draft is invalid, which row fields are (FE-BATCH-10).
 */
export type BatchPaymentDraftCheck = { readonly valid: boolean; readonly count: number; readonly total: string | null; readonly problem: string | null; readonly code: string | null;
  readonly rows?: readonly BatchPaymentRowIssue[] };
const DRAFT_PROBLEM: Readonly<Record<string, string>> = {
  BATCH_PAYMENT_TOO_FEW_RECIPIENTS: 'Add at least 2 recipients.',
  BATCH_PAYMENT_TOO_MANY_RECIPIENTS: 'A Batch Payment pays at most 8 recipients.',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R08): one short sentence; the invalid row is highlighted (`rows`, aria-invalid). The validation itself is
  // unchanged: a mixed-case EVM address must still match its checksum, a Solana address is still exact base58 on the curve.
  BATCH_PAYMENT_RECIPIENT_INVALID: 'Enter a valid address.',
  BATCH_PAYMENT_DUPLICATE_RECIPIENT: 'An address appears more than once. Remove the repeated recipient: payments are never merged.',
  BATCH_PAYMENT_AMOUNT_INVALID: 'Enter a positive amount for every recipient.',
  BATCH_PAYMENT_AMOUNT_ABOVE_MAXIMUM: 'An ETH amount is above the per-payment maximum FloFi sends on this network. Lower it or split the payment.',
  BATCH_PAYMENT_AMOUNT_TOO_PRECISE: 'An amount has more decimal places than this asset allows.',
  BATCH_PAYMENT_NETWORK_UNSUPPORTED: 'Batch Payment is available on Base, Arbitrum One, Ethereum, Robinhood Chain, Solana and Bitcoin.',
  // KAN-20: Solana-only problems (the EVM copy above is unchanged).
  BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID: 'Enter a valid address.',
  BATCH_PAYMENT_SOLANA_RECIPIENT_RESERVED: 'A recipient is a Solana program, system account or token mint, which cannot receive a payment. Use the recipient\'s wallet address.',
  BATCH_PAYMENT_RECIPIENT_IS_SENDER: 'A recipient is the Solana wallet you are paying from. Remove it: a Batch Payment never pays your own wallet.',
  // BUILD-BITCOIN-WALLET-005 (P04): Bitcoin-only problems.
  BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID: 'Enter a valid Bitcoin address (bc1…, 1… or 3…).',
  BATCH_PAYMENT_BITCOIN_TOTAL_OUT_OF_RANGE: 'The amounts of this Batch Payment add up to more bitcoin than exists.',
  BATCH_PAYMENT_BITCOIN_AMOUNT_DUST: 'An amount is too small for the Bitcoin network to carry. Send a larger amount.',
  BATCH_PAYMENT_TOTAL_OUT_OF_RANGE: 'The amounts of this Batch Payment are larger than Solana can carry.',
};
const ASSET_PROBLEM = 'Choose an asset available for Batch Payment on this network.';
/**
 * `options.solanaOwner`: the connected Solana wallet (Solana drafts only): a recipient equal to it, exactly, is refused as a self-send. EVM drafts
 * ignore `options` (the same result object).
 */
export function checkBatchPaymentDraft(draft: BatchPaymentInput, options: { readonly solanaOwner?: string | null } = {}): BatchPaymentDraftCheck {
  const input = draft && typeof draft === 'object' ? normalizeBatchPaymentDraft(draft) : draft;
  const count = Array.isArray(input?.payments) ? input.payments.length : 0;
  const owner = input?.network === BATCH_PAYMENT_SOLANA_NETWORK ? options.solanaOwner ?? null : null;
  const invalid = (code: string, problem: string): BatchPaymentDraftCheck => ({ valid: false, count, total: batchPaymentDraftTotal(input), code, problem, rows: draftRowIssues(input, owner) });
  // FE-BATCH-07: no asset chosen (a network change cleared one the new network does not offer): that is the problem until the person picks one.
  if (input && typeof input === 'object' && !input.asset) return invalid('BATCH_PAYMENT_ASSET_REQUIRED', ASSET_PROBLEM);
  try {
    const details = batchPaymentDetails(createAuthoredBatchPayment('batch-payment-draft', input));
    if (details && owner && input.payments.some(p => p.recipient === owner)) return invalid('BATCH_PAYMENT_RECIPIENT_IS_SENDER', DRAFT_PROBLEM.BATCH_PAYMENT_RECIPIENT_IS_SENDER!);
    return details ? { valid: true, count, total: details.total, problem: null, code: null, rows: input.payments.map(() => ({ recipient: false, amount: false })) }
      : invalid('BATCH_PAYMENT_ASSET_UNSUPPORTED', ASSET_PROBLEM);
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : 'BATCH_PAYMENT_FIELDS_INVALID';
    return invalid(code, DRAFT_PROBLEM[code] ?? (/ASSET|TOKEN|CATALOG/.test(code) ? ASSET_PROBLEM : 'Check the recipients and amounts.'));
  }
}
