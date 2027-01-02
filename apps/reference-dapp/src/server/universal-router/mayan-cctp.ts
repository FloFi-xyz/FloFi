// SPDX-License-Identifier: AGPL-3.0-only
/** Solana FAST_MCTP direct instructions and EVM (Base, Arbitrum One, Ethereum) USDC receipts. These checks do not authorize a
 * route. In particular a quote, a provider status or an unverified message is never a burn proof.
 * Layouts: Mayan swap-sdk fastMctp, Base FastMCTP.sol, Circle MessageTransmitterV2 and BaseTokenMessenger.
 *
 * BUILD-FLOFI-MAYAN-INTEGRATION-001 trust model (owner decision, Mayan only): the official Mayan deployments (pinned below, checked
 * before use and at redemption), Mayan's quote and status APIs, and Circle's CCTP V2 Iris message and attestation API are accepted
 * protocol dependencies. Circle assigns the V2 nonce off chain; its association of a finalized source transaction with a message
 * (`GET /v2/messages/{sourceDomain}?transactionHash=`) is trusted. FloFi still verifies everything the protocol exposes: the exact
 * owner-signed transaction, the finalized debit and burn, every message field, the destination redemption of exactly that message
 * and attestation, and the recipient's net credit. */
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { createHash } from 'node:crypto';
import { isStrictSolanaSigner, setComputeUnitLimit, setComputeUnitPrice, base58Encode, associatedTokenAddress, findProgramAddress, compileMessageV0, decompileMessageV0, serializeMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes,
  serializeSignedTransaction, supplyTopic, toBase64, verifyEd25519, verifySolanaWalletGuard, type SignedSolanaTransaction, type SolanaFeeAuthorization, type SolanaWalletGuard, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID as ATA } from '@defi-workflow-engine/reference-compiler';
import { solanaCredit, solanaFinalizedTransaction } from './solana-chain.ts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalHttp } from './http.ts';
import { evmCanonicalReceipt, evmCodeSha256, sha256Hex, hex, isObject, quantity } from './evm-chain.ts';

const PROGRAM = 'Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5';
export const MAYAN_FAST_MCTP_PROGRAM = PROGRAM;
const CORE = 'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC';
const CCTP_MESSENGER_PROGRAM = 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe';
/** Circle's CCTP V2 programs on Solana: MessageTransmitterV2 and TokenMessengerMinterV2. */
export const CIRCLE_SOLANA_TRANSMITTER = CORE, CIRCLE_SOLANA_MESSENGER = CCTP_MESSENGER_PROGRAM;
export const MAYAN_SOURCE_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MINT = MAYAN_SOURCE_USDC;
const MAYAN = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741';
/** Mayan FastMCTP (the same address and bytecode on Base, Arbitrum One and Ethereum): the CCTP V2 mint recipient and destination caller. */
export const MAYAN_BASE_FAST_MCTP = MAYAN;
export const MAYAN_EVM_FAST_MCTP = MAYAN;
export const MAYAN_BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TRANSMITTER = '0x81d40f21f12a8f0e3252bccb954d722d4c464b64';
const MESSENGER = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d';
/** Circle CCTP V2 MessageTransmitterV2 and TokenMessengerV2 (the same addresses on Base, Arbitrum One and Ethereum). */
export const CIRCLE_V2_TRANSMITTER = TRANSMITTER, CIRCLE_V2_MESSENGER = MESSENGER;
/** Mayan FastMCTP's runtime code hash (sha256), the same on every pinned EVM chain. */
export const MAYAN_FAST_MCTP_CODE_SHA256 = '43019214a5354de484670e78f104b37407fdc5c17a055bb526968cab38c1d7dc';
function requireProof(ok: unknown, code = 'MAYAN_CCTP_PROOF_INVALID'): asserts ok {
  if (!ok) throw new Error(code);
}
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYSTEM = '11111111111111111111111111111111';
export type MayanDirectIntent = Readonly<{ owner: string; messageAccount: string; blockhash: string; randomKey: number;
  recipient: string; amount: bigint; minimum: bigint; redeemFee: bigint; maxFee: bigint;
  /** BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the EVM destination (CAIP-2 chain): Base (absent, the original route), Arbitrum One or Ethereum. */
  destination?: string;
  /**
   * BUILD-FLOFI-MULTICHAIN-COVERAGE-001: FAST_MCTP order mode (auction, payload 3; the SDK's `init_order_ledger` mode 2 and `create_order`): the
   * output token (32-byte hex, zero for the destination's native coin), its minimum (at most 8 decimals), Mayan's refund fee and the deadline.
   * `minimum` is then the order's minimum in the output token's base units. Absent: the direct bridge (payload 1).
   */
  order?: { readonly tokenOut: string; readonly amountOutMin: bigint; readonly refundFee: bigint; readonly deadline: bigint };
  /** Optional ComputeBudget limit and price (micro-lamports), placed first as the official SDK does with its priority fee. */
  computeUnitLimit?: number; computeUnitPrice?: string }>;
type DirectIntent = MayanDirectIntent;
export type MayanSigningReview = DirectIntent & { readonly message: string;
  /** KAN-164: the message account signs after the owner's wallet, over exactly what that wallet returned. Absent: it signed at Review. */ readonly signsAfterWallet?: true;
  /** KAN-158: the network fee the Review authorized at most, which the wallet may choose under. Only with `signsAfterWallet`. */ readonly authorizedFee?: SolanaFeeAuthorization | null };
type SigningReview = MayanSigningReview;
/** Circle CCTP V2 domains: Solana (source) and Base (the original destination). Standard finality only: no Circle fee and no expiration. */
export const MAYAN_CCTP = Object.freeze({ sourceDomain: 5, destinationDomain: 6, minFinalityThreshold: 2000, circleMaxFee: 0n });

/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01): the EVM destinations of the direct Solana USDC → USDC FAST_MCTP route, each with its Circle CCTP V2
 * domain, native USDC and the pinned proxies and implementations of Circle's MessageTransmitterV2, TokenMessengerV2 and USDC (address, proxy code
 * hash, implementation slot, implementation, implementation code hash). Observed read-only on 2026-12-15 (Base block 0x434eb0f, Arbitrum One block
 * 0x1fcb63c4, Ethereum block 0x1966355); Mayan FastMCTP's code hash is the same on all three. An unreviewed upgrade fails closed.
 */
export type MayanEvmDestination = Readonly<{ chain: string; chainId: bigint; mayanChain: 'base' | 'arbitrum' | 'ethereum'; domain: number; usdc: string;
  proxies: readonly (readonly [string, string, string, string, string])[] }>;
const ERC1967 = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const USDC_SLOT = '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3';
const CIRCLE_PROXY = '501b4a60e24ea82032b7442d75995dee3bdbfc17b25caffc3c955eadc8c2a418';
const MESSENGER_PIN = [MESSENGER, CIRCLE_PROXY, ERC1967, '0x555e272506c06e7e559d57418563742afe363ec8', '81ca2a58e76495642226a9ba09391e5c4c6f8edf618f205dff274d1313144ffa'] as const;
const DESTINATIONS: Readonly<Record<string, MayanEvmDestination>> = Object.freeze({
  'eip155:8453': Object.freeze({ chain: 'eip155:8453', chainId: 8453n, mayanChain: 'base' as const, domain: 6, usdc: MAYAN_BASE_USDC, proxies: [
    [TRANSMITTER, CIRCLE_PROXY, ERC1967, '0x7db629f6acc20be49a0a7565c21cc178e9ac21e3', '5814f08b2cfc739969f545b292e0bac835b38011d5efbd936f921bde393d8fca'], MESSENGER_PIN,
    [MAYAN_BASE_USDC, '98d785fcb1bf847f287adc2310759fd94cc13e754b974bc72131382e8266f607', USDC_SLOT, '0x2ce6311ddae708829bc0784c967b7d77d19fd779',
      'dcb3b7ca28662970d0a7cdad420e529fb837d7bf8a246b1a680c20e153db79e8']] as const }),
  'eip155:42161': Object.freeze({ chain: 'eip155:42161', chainId: 42161n, mayanChain: 'arbitrum' as const, domain: 3, usdc: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', proxies: [
    [TRANSMITTER, CIRCLE_PROXY, ERC1967, '0x7b93db2bc72faf642cec0adcac4f91718831a1f4', 'bad293319d77ab3eed9877b254f57c176ef942e6f1afc7baf352e5685481a775'], MESSENGER_PIN,
    ['0xaf88d065e77c8cc2239327c5edb3a432268e5831', 'b46445c0c96a50cd0ae6245d2ceb5058fbbcd24afad9cb878974d8f17b4655c8', USDC_SLOT, '0x86e721b43d4ecfa71119dd38c0f938a75fdb57b3',
      '797e69ed01b4d30f42e4ec030279528c6fba9cafef2e446e966d10c0e5c23c85']] as const }),
  'eip155:1': Object.freeze({ chain: 'eip155:1', chainId: 1n, mayanChain: 'ethereum' as const, domain: 0, usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', proxies: [
    [TRANSMITTER, CIRCLE_PROXY, ERC1967, '0xa30c41865729c248067704d4db9f38385cbe1186', 'b7b2a422acb8daa761be34977acc451fc3754cec19ec8e11d1cb572e3861307d'], MESSENGER_PIN,
    ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'c1bcd4dc4f30c4dcf6c9fe462abeaf2efefc065dcb4dec74996e471f1ce219b4', USDC_SLOT, '0x43506849d7c04f9138d1a2050bbf3a0c054402dd',
      '21a831a7cff1a353b295490f43a66e48e55d1c76c60cd89b24138efd8e8b7c8a']] as const }),
});
/** The EVM destination chains of the direct route. */
export const MAYAN_EVM_DESTINATION_CHAINS: readonly string[] = Object.freeze(Object.keys(DESTINATIONS));
/** The pinned destination of `chain` (Base when absent), or a proof failure for any other chain. */
export function mayanDestination(chain: string | undefined = 'eip155:8453'): MayanEvmDestination {
  const d = DESTINATIONS[chain];
  requireProof(d);
  return d;
}
/** The destination of a Mayan chain name (`base`, `arbitrum`, `ethereum`), or null. */
export const mayanDestinationOfMayanChain = (name: string | null | undefined): MayanEvmDestination | null =>
  Object.values(DESTINATIONS).find(d => d.mayanChain === name) ?? null;

export const anchor = (instruction: string) => createHash('sha256').update('global:' + instruction).digest().subarray(0, 8);

/** The bridge ledger: the order's identity on Solana and the CCTP message sender (Mayan swap-sdk `LEDGER_BRIDGE` seed). */
export function mayanLedger(owner: string, randomKey: number, order = false): string {
  requireProof(isStrictSolanaSigner(owner) && Number.isInteger(randomKey) && randomKey >= 0 && randomKey <= 65535);
  const key = Buffer.alloc(2);
  key.writeUInt16LE(randomKey);
  return findProgramAddress([Buffer.from(order ? 'LEDGER_ORDER' : 'LEDGER_BRIDGE'), publicKeyBytes(owner), key], PROGRAM);
}
type LedgerIntent = Pick<DirectIntent, 'owner' | 'recipient' | 'randomKey' | 'amount' | 'minimum' | 'redeemFee' | 'maxFee' | 'destination' | 'order'>;
/** `init_bridge_ledger` (swap-sdk `createFastMctpBridgeLedgerInstruction`, mode 1): the owner is payer and relayer; no gas drop,
 * Solana relayer fee, referrer or custom payload. Binds recipient, amount, redeem fee, Circle fee, domain and finality. */
export function mayanInitBridgeLedger(intent: LedgerIntent) {
  const { owner, recipient, randomKey, amount, minimum, redeemFee, maxFee, order } = intent, destination = mayanDestination(intent.destination);
  requireProof(isStrictSolanaSigner(owner) && /^0x[0-9a-f]{40}$/.test(recipient) &&
    BigInt(recipient) !== 0n && ![MAYAN, destination.usdc, TRANSMITTER, MESSENGER].includes(recipient) &&
    amount < (1n << 64n) && minimum > 0n && (order ? /^[0-9a-f]{64}$/.test(order.tokenOut) && order.amountOutMin > 0n && order.amountOutMin < (1n << 64n) &&
      order.refundFee >= 0n && order.refundFee < (1n << 64n) && order.deadline > 0n && order.deadline < (1n << 64n) && redeemFee + maxFee < amount
      : minimum <= mayanDirectFloor(amount, maxFee, redeemFee)));
  const ledger = mayanLedger(owner, randomKey, order !== undefined), key = Buffer.alloc(2);
  key.writeUInt16LE(randomKey);
  const vault = associatedTokenAddress(ledger, MINT, SPL, ATA);
  if (order) {
    // `init_order_ledger` (swap-sdk `createFastMctpOrderLedgerInstruction`, mode 2): owner payer and relayer, no gas drop, Solana fee or referrer.
    const data = Buffer.alloc(180);
    anchor('init_order_ledger').copy(data);
    Buffer.from(recipient.slice(2).padStart(64, '0'), 'hex').copy(data, 8);
    data.writeBigUInt64LE(amount, 40);
    data.writeBigUInt64LE(redeemFee, 56);
    data.writeBigUInt64LE(order.refundFee, 64);
    data.writeUInt32LE(destination.domain, 80);
    key.copy(data, 84);
    data[86] = 2;
    Buffer.from(order.tokenOut, 'hex').copy(data, 87);
    data.writeBigUInt64LE(order.amountOutMin, 119);
    data.writeBigUInt64LE(order.deadline, 127);
    data.writeBigUInt64LE(maxFee, 168);
    data.writeUInt32LE(MAYAN_CCTP.minFinalityThreshold, 176);
    const keys = [owner, ledger, owner, vault, MINT, SYSTEM], writable = [0, 1, 2];
    return { ledger, vault, programId: PROGRAM, data, accounts: keys.map((pubkey, i) => ({ pubkey, isSigner: pubkey === owner, isWritable: writable.includes(i) })) };
  }
  const init = Buffer.alloc(124);
  anchor('init_bridge_ledger').copy(init);
  Buffer.from(recipient.slice(2), 'hex').copy(init, 20);
  init.writeBigUInt64LE(amount, 40);
  init.writeBigUInt64LE(redeemFee, 56);
  init.writeUInt32LE(destination.domain, 72); // Circle destination domain (Base 6, Arbitrum One 3, Ethereum 0)
  key.copy(init, 109);
  init.writeBigUInt64LE(maxFee, 111);
  init.writeUInt32LE(MAYAN_CCTP.minFinalityThreshold, 119);
  init[123] = 1;
  const keys = [owner, ledger, owner, vault, PROGRAM, MINT, SYSTEM], writable = [0, 1, 2];
  return { ledger, vault, programId: PROGRAM, data: init,
    accounts: keys.map((pubkey, i) => ({ pubkey, isSigner: pubkey === owner, isWritable: writable.includes(i) })) };
}

/** Reconstruct only the direct, owner-paid Solana USDC → EVM USDC mode (Base, Arbitrum One, Ethereum). No lookup tables,
 * CPI proxy, arbitrary instructions, referral, gas drop, destination call or swap. */
export function mayanDirectMessage(intent: DirectIntent) {
  const { owner, messageAccount, blockhash, amount } = intent;
  requireProof(isStrictSolanaSigner(owner) && isStrictSolanaSigner(messageAccount) && owner !== messageAccount);
  const initialize = mayanInitBridgeLedger(intent), { ledger, vault } = initialize;
  const budget = mayanComputeBudget(intent);
  const source = associatedTokenAddress(owner, MINT, SPL, ATA);
  const pda = (name: string, ...args: Uint8Array[]) => findProgramAddress([Buffer.from(name), ...args], CCTP_MESSENGER_PROGRAM);
  const transfer = Buffer.alloc(9);
  transfer[0] = 3;
  transfer.writeBigUInt64LE(amount, 1);
  const ix = (programId: string, keys: string[], writable: number[], data: Buffer) => ({ programId, data,
    accounts: keys.map((pubkey, i) => ({ pubkey, isSigner: pubkey === owner || pubkey === messageAccount, isWritable: writable.includes(i) })) });
  const instructions = [...budget,
    ix(ATA, [owner, vault, ledger, MINT, SYSTEM, SPL], [0, 1], Buffer.from([1])),
    ix(SPL, [source, vault, owner], [0, 1], transfer),
    ix(PROGRAM, initialize.accounts.map(a => a.pubkey), [0, 1, 2], initialize.data),
    ix(PROGRAM, [ledger, vault, owner, PROGRAM, MINT, pda('denylist_account', publicKeyBytes(owner)), pda('sender_authority'),
      pda('denylist_account', publicKeyBytes(ledger)), pda('token_messenger'), pda('remote_token_messenger', Buffer.from(String(mayanDestination(intent.destination).domain))),
      pda('token_minter'), pda('local_token', publicKeyBytes(MINT)), pda('__event_authority'),
      findProgramAddress([Buffer.from('message_transmitter')], CORE), messageAccount, CORE, CCTP_MESSENGER_PROGRAM, SPL, SYSTEM],
    // `bridge`, or for an order `create_order` (the same CCTP accounts; the ledger read-only, the relayer account writable, as the SDK marks them).
    intent.order ? [1, 2, 3, 4, 11, 13, 14] : [0, 1, 2, 4, 11, 13, 14], anchor(intent.order ? 'create_order' : 'bridge')),
  ];
  requireProof(instructions.flatMap(i => [i.programId, ...i.accounts.map(a => a.pubkey)]).filter(k => k === messageAccount).length === 1);
  return serializeMessageV0(compileMessageV0(owner, instructions, blockhash, {}));
}

/** ComputeBudget instructions of the intent (none, or a limit with an optional price); the bridge instruction follows the four Mayan ones. */
function mayanComputeBudget(intent: Pick<DirectIntent, 'computeUnitLimit' | 'computeUnitPrice'>) {
  if (intent.computeUnitLimit === undefined) { requireProof(intent.computeUnitPrice === undefined); return []; }
  requireProof(Number.isSafeInteger(intent.computeUnitLimit) && intent.computeUnitLimit >= 50_000 && intent.computeUnitLimit <= 1_400_000 &&
    (intent.computeUnitPrice === undefined || /^(0|[1-9][0-9]{0,12})$/.test(intent.computeUnitPrice)));
  return [setComputeUnitLimit(intent.computeUnitLimit), ...setComputeUnitPrice(intent.computeUnitPrice ?? '0')];
}

/** The message account signs the exact independently compiled Review before the wallet, or, when the Review says
 * `signsAfterWallet`, has not signed yet: Phantom asks to be the first signer and may show its security warning for a
 * transaction another key signed before it. No signer key is ever received. Reject CPI wrappers and any extra use of the temporary signer. */
export function mayanWalletHandoff(review: SigningReview, partial: string): string {
  const { signatures, message } = parseTransaction(fromBase64(partial));
  const parsed = parseMessageV0(message);
  requireProof(toBase64(message) === review.message && signatures.length === 2 && parsed.header[0] === 2 && parsed.header[1] === 0 &&
    parsed.staticKeys[0] === review.owner && parsed.staticKeys[1] === review.messageAccount && review.owner !== review.messageAccount &&
    signatures[0]!.every(b => b === 0) && (review.signsAfterWallet ? signatures[1]!.every(b => b === 0)
      : signatures[1]!.some(b => b !== 0) && verifyEd25519(signatures[1]!, message, review.messageAccount)), 'MAYAN_MESSAGE_SIGNATURE_INVALID');
  requireProof(toBase64(mayanDirectMessage(review)) === review.message, 'MAYAN_MESSAGE_ACCOUNT_INVALID');
  requireProof(fromBase64(partial).length <= 1232 && toBase64(serializeSignedTransaction(signatures, message)) === partial);
  return partial;
}

/** Both signatures over the reviewed message. Where the message account signs last, the wallet may also have appended verified Lighthouse
 * assertions around the deposit and chosen its fee inside the ceiling the Review authorized (`verifySolanaWalletGuard`, KAN-158); nothing else may differ. */
export function verifyMayanWalletReturn(review: SigningReview, partial: string, signed: string): SignedSolanaTransaction {
  const prior = parseTransaction(fromBase64(mayanWalletHandoff(review, partial)));
  const { signatures, message } = parseTransaction(fromBase64(signed));
  if (review.signsAfterWallet) {
    requireProof(signatures.length === 2, 'MAYAN_WALLET_SIGNATURE_INVALID');
    let walletGuard: SolanaWalletGuard | null = null;
    try { walletGuard = verifySolanaWalletGuard(prior.message, message, {}, review.authorizedFee, 'AROUND'); } catch { requireProof(false, 'MAYAN_WALLET_SIGNATURE_INVALID'); }
    requireProof(verifyEd25519(signatures[0]!, message, review.owner) && verifyEd25519(signatures[1]!, message, review.messageAccount) &&
      toBase64(serializeSignedTransaction(signatures, message)) === signed, 'MAYAN_WALLET_SIGNATURE_INVALID');
    return { signature: base58Encode(signatures[0]!), transaction: signed, ...walletGuard ? { walletGuard } : {} };
  }
  requireProof(signatures.length === 2 && toBase64(message) === review.message && toBase64(signatures[1]!) === toBase64(prior.signatures[1]!) &&
    verifyEd25519(signatures[0]!, message, review.owner) && toBase64(serializeSignedTransaction(signatures, message)) === signed,
  'MAYAN_WALLET_SIGNATURE_INVALID');
  return { signature: base58Encode(signatures[0]!), transaction: signed };
}

// A finalized debit proves the reviewed transaction landed. It cannot alone identify a CCTP nonce.
export async function verifyMayanSourceDebit(rpc: Parameters<typeof solanaFinalizedTransaction>[0], review: SigningReview,
  partial: string, signed: string) {
  const { signature } = verifyMayanWalletReturn(review, partial, signed);
  const tx = await solanaFinalizedTransaction(rpc, signature);
  if (!tx) return null;
  const message = tx.keys.indexOf(review.messageAccount);
  requireProof(tx.err === null && toBase64(tx.bytes) === signed && message === 1 && tx.pre[message] === 0n && tx.post[message]! > 0n &&
    solanaCredit(tx, review.owner, MINT) === -review.amount, 'MAYAN_SOURCE_DEBIT_INVALID');
  return { signature, slot: tx.slot, contentHash: tx.contentHash, amount: review.amount };
}

// The nonce Circle assigned to the finalized Solana burn (CCTP V2 assigns it off chain; Iris associates it with the source transaction).
type Burn = { readonly nonce: string; readonly messageSender: string; readonly amount: bigint; readonly recipient: string;
  readonly minimum: bigint; readonly hook: string; readonly maxFee: bigint; /** The EVM destination chain (Base when absent). */ readonly destination?: string;
  /**
   * BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the message's origin when it is not the Solana ledger (absent: Solana domain 5, Circle's Solana token
   * messenger, Solana USDC, `messageSender` the ledger, standard finality 2000). Words are 32-byte hex without 0x; `finality` is Circle's executed
   * finality threshold of the attested message.
   */
  readonly origin?: { readonly domain: number; readonly sender: string; readonly burnToken: string; readonly messageSender: string; readonly finality: number } };
const word = (value: bigint) => value.toString(16).padStart(64, '0');
const address = (value: string) => '0x' + value.slice(2).padStart(64, '0');
const bytes = (key: string) => Buffer.from(publicKeyBytes(key)).toString('hex');
const RECEIVED = supplyTopic('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)');
const MINTED = supplyTopic('MintAndWithdraw(address,uint256,address,uint256)');
const TRANSFER = supplyTopic('Transfer(address,address,uint256)');
const REFUND = supplyTopic('OrderRefunded(uint32,bytes32,uint256)');
const FULFILLED = supplyTopic('OrderFulfilled(uint32,bytes32,uint256)');

/** Require Circle receipt, mint and net USDC credit in the same final canonical destination tx (Base, Arbitrum One or Ethereum).
 * Payload 1 is redeem-only. A refund requires payload 3 and the matching Mayan OrderRefunded.
 * BUILD-FLOFI-PRODUCT-FIX-005 (P02): "final" is the destination's `safe` head — the finality every other bridge settlement in FloFi already
 * reconciles on (`evmSafeHead`: the universal and router settlement, Mayan Swift) — instead of the `finalized` head. On Base that head was
 * measured ~18 min behind the tip against ~1 min for `safe`, so a delivered Solana → Base transfer stayed "awaiting independent verification"
 * for most of that time. Every proof below (canonical receipt, this exact CCTP message and nonce, the mint, the recipient's net credit) is
 * unchanged, and the block hash at that height is read again before the run reconciles. As on those paths, a reorganization after the
 * run reconciled is not detected (the safe head is the accepted finality). */
export async function verifyMayanBaseSettlement(rpc: Rpc, burn: Burn, hash: string, redemption?: { blockHash: string; blockNumber: string }) {
  const destination = mayanDestination(burn.destination), USDC = destination.usdc;
  const origin = burn.origin ?? { domain: MAYAN_CCTP.sourceDomain, sender: bytes(CCTP_MESSENGER_PROGRAM), burnToken: bytes(MINT), messageSender: bytes(burn.messageSender),
    finality: MAYAN_CCTP.minFinalityThreshold };
  requireProof([origin.sender, origin.burnToken, origin.messageSender].every(w => /^[0-9a-f]{64}$/.test(w)) && Number.isInteger(origin.domain) && origin.domain >= 0 &&
    origin.domain !== destination.domain && [1000, 2000].includes(origin.finality));
  requireProof(/^0x[0-9a-f]{64}$/.test(hash) && /^0x[0-9a-f]{64}$/.test(burn.nonce) && BigInt(burn.nonce) !== 0n &&
    /^0x[0-9a-f]{40}$/.test(burn.recipient) && ![MAYAN, USDC, TRANSMITTER, MESSENGER].includes(burn.recipient) &&
    BigInt(burn.recipient) !== 0n && burn.amount > 0n && burn.amount < (1n << 64n) && burn.minimum > 0n &&
    // An order's minimum is in its output token; a bridge's is USDC, at most what was burned.
    (burn.hook.startsWith('0x03') || burn.minimum <= burn.amount) && burn.maxFee >= 0n && burn.maxFee < burn.amount &&
    /^0x(?:01[0-9a-f]{226}|03[0-9a-f]{274})$/.test(burn.hook) && burn.hook.slice(4, 68) === address(burn.recipient).slice(2));
  requireProof(quantity(await rpc('eth_chainId', [])) === destination.chainId);
  const final = await rpc('eth_getBlockByNumber', ['safe', false]);
  const receipt = await evmCanonicalReceipt(rpc, hash);
  requireProof(isObject(final) && receipt && quantity(receipt.status) === 1n && quantity(receipt.blockNumber) <= quantity(final.number) &&
    hex(receipt.to) === MAYAN && Array.isArray(receipt.logs), 'MAYAN_DESTINATION_NOT_FINAL');
  if (redemption) requireProof(hex(receipt.blockHash) === redemption.blockHash && hex(receipt.blockNumber) === redemption.blockNumber);
  const logs = receipt.logs.map((log: unknown) => {
    requireProof(isObject(log) && log.removed !== true && hex(log.transactionHash) === hash &&
      hex(log.blockHash) === hex(receipt.blockHash) && quantity(log.blockNumber) === quantity(receipt.blockNumber) && Array.isArray(log.topics));
    return { emitter: hex(log.address), topics: log.topics.map(hex), data: hex(log.data) };
  });
  const events = (contract: string, topic: string) => logs.filter(l => l.emitter === contract && l.topics[0] === topic);
  const received = events(TRANSMITTER, RECEIVED), minted = events(MESSENGER, MINTED), refunds = events(MAYAN, REFUND);
  const r = received[0], m = minted[0];
  requireProof(received.length === 1 && minted.length === 1 && r && m && r.topics.length === 4 &&
    r.topics[1] === address(MAYAN) && r.topics[2] === burn.nonce && r.topics[3] === '0x' + word(BigInt(origin.finality)) &&
    m.topics.length === 3 && m.topics[1] === address(MAYAN) && m.topics[2] === address(USDC) && m.data.length === 130);
  const amount = BigInt(m.data.slice(0, 66)), fee = BigInt('0x' + m.data.slice(66));
  requireProof(amount > 0n && amount + fee === burn.amount && fee <= burn.maxFee);
  const prefix = '00000001' + origin.burnToken + address(MAYAN).slice(2) + word(burn.amount) + origin.messageSender + word(burn.maxFee) + word(fee);
  const expiration = r.data.slice(2 + 256 + prefix.length, 2 + 256 + prefix.length + 64);
  const body = prefix + expiration + burn.hook.slice(2);
  requireProof(expiration.length === 64 && r.data === '0x' + word(BigInt(origin.domain)) + origin.sender + word(96n) + word(BigInt(body.length / 2)) +
    body.padEnd(Math.ceil(body.length / 64) * 64, '0'));
  const transfers = events(USDC, TRANSFER), to = address(burn.recipient), fulfilled = events(MAYAN, FULFILLED);
  // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: an order (payload 3) fulfilled by its auction winner. The pinned FastMCTP minted exactly this message's USDC
  // to itself and states, in its own OrderFulfilled event for this message's (source domain, nonce), the amount of the order's output token it
  // delivered to the order's recipient (it enforces the order's amountOutMin itself). An ERC-20 output must also show that credit to the recipient.
  if (burn.hook.startsWith('0x03') && fulfilled.length) {
    const event = fulfilled[0]!, delivered = BigInt('0x' + event.data.slice(130, 194)), tokenOut = '0x' + burn.hook.slice(92, 132);
    requireProof(fulfilled.length === 1 && !refunds.length && event.topics.length === 1 && event.data.length === 194 &&
      event.data.slice(0, 130) === '0x' + word(BigInt(origin.domain)) + burn.nonce.slice(2) &&
      transfers.filter(t => t.topics[1] === '0x' + word(0n) && t.topics[2] === address(MAYAN) && BigInt(t.data) === amount).length === 1 &&
      delivered > 0n && delivered >= burn.minimum, 'MAYAN_FULFILL_MISMATCH');
    if (BigInt(tokenOut) !== 0n) {
      const credits = logs.filter(l => l.emitter === tokenOut && l.topics[0] === TRANSFER && l.topics.length === 3 && l.topics[2] === to && l.data.length === 66);
      requireProof(credits.reduce((sum, t) => sum + BigInt(t.data), 0n) === delivered, 'MAYAN_FULFILL_MISMATCH');
    }
    return { kind: 'DELIVERED' as const, amount: delivered, hash };
  }
  const credit = transfers.filter(t => t.topics[2] === to);
  requireProof(transfers.every(t => t.topics.length === 3 && t.data.length === 66 && t.topics[1] !== to) &&
    transfers.filter(t => t.topics[1] === '0x' + word(0n) && t.topics[2] === address(MAYAN) && BigInt(t.data) === amount).length === 1 &&
    credit.length === 1 && credit[0]!.topics[1] === address(MAYAN));
  const paid = BigInt(credit[0]!.data);
  if (burn.hook.startsWith('0x03')) {
    const refundFee = BigInt('0x' + burn.hook.slice(180, 196));
    requireProof(refunds.length === 1 && refunds[0]!.topics.length === 1 && refunds[0]!.data === '0x' + word(BigInt(origin.domain)) + burn.nonce.slice(2) + word(amount) &&
      transfers.filter(t => t.topics[1] === address(MAYAN) && t.topics[2] !== to && BigInt(t.data) === refundFee).length === 1 &&
      paid > 0n && paid + refundFee === amount, 'MAYAN_REFUND_MISMATCH');
    return { kind: 'REFUNDED' as const, amount: paid, hash };
  }
  const redeemFee = BigInt('0x' + burn.hook.slice(84, 100));
  requireProof(!refunds.length && burn.hook.slice(164, 166) === '00' && paid >= burn.minimum &&
    paid >= mayanDirectFloor(amount, 0n, redeemFee) && paid + redeemFee <= amount, 'MAYAN_MINT_MISMATCH');
  return { kind: 'DELIVERED' as const, amount: paid, hash };
}

// FastMCTP.redeem computes the protocol fee at redemption (capped at 100 bps).
// The non-auction hook has no amountOutMin. Never treat the current fee as a guarantee.
export function mayanDirectFloor(input: bigint, circleMaxFee: bigint, redeemFee: bigint) {
  requireProof(input > 0n && circleMaxFee >= 0n && redeemFee >= 0n && circleMaxFee + redeemFee < input);
  const net = input - circleMaxFee - redeemFee;
  return net - net / 100n;
}

// Observed finalized loader state at Solana slot 481595581 and Base block 0x433c50c; re-read unchanged at Solana slot 481633081 and
// Base block 0x4346214 (2026-12-15). A matching fingerprint establishes identity: the official deployment, its upgrade authority and
// Circle's proxies and implementations. Source-to-binary reproduction is not required for Mayan (owner decision); an unreviewed
// upgrade or substitution still fails closed (UNIVERSAL_UNEXPECTED_CONTRACT) until the pins are reviewed again.
const PROGRAMS = [
  [PROGRAM, 'CvTDZ4Wq6znJKM6Rp3ceXCT9mWjSL9WZsAu5vy5FY2u1', 462537060, 'CdzQ3EsNGEzu5K9w1RG9m1rPW6gbckV823VWDJ9ghkdr', 'd6cc5c1a5252d06c92919661bc6f139a090b9191be3523ffb45ffe48f1dfa7ea'],
  [CORE, '2w2zCf9f5iyr7qcuWQH4DFNNahBZHgYkL4UVU3p5T1iS', 343321624, '9SxKDZRge2ianVfwP1MxzwREMHCn28gdGbrvhTNRGWRq', 'abbe67181ec4edcad11f4a0773d8bf658b2e599d6f1365ebfee1ab0f85fe9bb4'],
  [CCTP_MESSENGER_PROGRAM, '9ZEnLvCp3weopBnSaoSSjn7hoVk6zMXMpfH3LjNzBFFF', 343322709, 'HaxwvTGZFT7K8yvQKaUNZxyD593jr4gXCppu4uqQhyXK', 'ccdac46adb68c570556bd15f7caddc52dd16fb96e0bbc8f5a46129555adbeeb2'],
] as const;
/** The FAST_MCTP program's pinned identity, shown at Review. */
export const MAYAN_PROGRAM_PIN = Object.freeze({ id: PROGRAM, programData: PROGRAMS[0][1], deploymentSlot: PROGRAMS[0][2], authority: PROGRAMS[0][3] });
type SourceRpc = Parameters<typeof solanaFinalizedTransaction>[0];

/** FastMCTP, Circle's MessageTransmitterV2 / TokenMessengerV2 (proxy, implementation slot, implementation) and USDC on one pinned EVM chain. */
export async function assertMayanEvmPins(rpc: Rpc, at: string, d: MayanEvmDestination): Promise<void> {
  const code = 'UNIVERSAL_UNEXPECTED_CONTRACT';
  requireProof(quantity(await rpc('eth_chainId', [])) === d.chainId && /^0x[0-9a-f]+$/.test(at), code);
  requireProof(await evmCodeSha256(rpc, MAYAN, at) === MAYAN_FAST_MCTP_CODE_SHA256, code);
  await Promise.all(d.proxies.map(async ([proxy, hash, slot, implementation, digest]) => {
    requireProof(await evmCodeSha256(rpc, proxy, at) === hash &&
      hex(await rpc('eth_getStorageAt', [proxy, slot, at])) === address(implementation) &&
      await evmCodeSha256(rpc, implementation, at) === digest, code);
  }));
}
/** `base`: the destination chain's RPC (Base when `destination` is absent; Arbitrum One or Ethereum otherwise). */
export async function assertMayanDeployments(source: SourceRpc, base: Rpc, at: string, minContextSlot: number, destination?: string) {
  const code = 'UNIVERSAL_UNEXPECTED_CONTRACT';
  let d: MayanEvmDestination;
  try { d = mayanDestination(destination); } catch { return requireProof(false, code); }
  await assertMayanEvmPins(base, at, d);
  await assertMayanSolanaPins(source, minContextSlot);
}
/** The Mayan FAST_MCTP program, Circle's CCTP V2 programs (loader state, upgrade authority, code hash) and Solana USDC at `minContextSlot`. */
export async function assertMayanSolanaPins(source: SourceRpc, minContextSlot: number) {
  const code = 'UNIVERSAL_UNEXPECTED_CONTRACT';
  requireProof(Number.isSafeInteger(minContextSlot) && PROGRAMS.every(([, , deployed]) => minContextSlot > deployed) &&
    await source('getGenesisHash', []) === UNIVERSAL_ROUTER_DEPLOYMENT.solana.genesisHash, code);
  // Each program and its ProgramData must fit in the bounded Solana RPC response.
  const accounts = (await Promise.all(PROGRAMS.map(async ([id, data], index) => {
    const keys = index === PROGRAMS.length - 1 ? [id, data, MINT] : [id, data];
    const result = await source('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'finalized', minContextSlot }]);
    requireProof(isObject(result) && isObject(result.context) && Number.isSafeInteger(result.context.slot) &&
      Number(result.context.slot) >= minContextSlot && Array.isArray(result.value) && result.value.length === keys.length, code);
    return result.value;
  }))).flat();
  const read = (index: number, executable: boolean, owner = 'BPFLoaderUpgradeab1e11111111111111111111111') => {
    const a: unknown = accounts[index];
    requireProof(isObject(a) && a.owner === owner && a.executable === executable && Array.isArray(a.data) && a.data[1] === 'base64', code);
    return Buffer.from(fromBase64(a.data[0], 16_000_000));
  };
  PROGRAMS.forEach(([, account, slot, authority, hash], i) => {
    const p = read(2 * i, true), d = read(2 * i + 1, false);
    requireProof(p.length === 36 && p.readUInt32LE() === 2 && base58Encode(p.subarray(4)) === account &&
      d.length > 45 && d.readUInt32LE() === 3 && d.readBigUInt64LE(4) === BigInt(slot) && d[12] === 1 &&
      base58Encode(d.subarray(13, 45)) === authority && sha256Hex(d.subarray(45)) === hash, code);
  });
  const mint = read(6, false, SPL);
  requireProof(mint.length === 82 && mint[44] === 6 && mint[45] === 1, code);
}

/** Select, from Circle's V2 answer for the finalized source transaction, the one message this reviewed burn produces. Every field is
 * rebuilt from the Review and compared byte for byte (domains, sender, recipient, caller, finality, token, amount, ledger, fees and
 * Mayan hook). The reviewed transaction contains exactly one burn: a second complete message, or two matching ones, is inconsistent
 * evidence and is refused. Standard finality only: Circle's executed fee and expiration are zero for this restricted path. */
export function mayanDirectAttestation(raw: unknown, signature: string, intent: DirectIntent) {
  const destination = mayanDestination(intent.destination);
  requireProof(isObject(raw) && Array.isArray(raw.messages) && raw.messages.length >= 1 && raw.messages.length <= 8 &&
    raw.sourceTxHash === signature);
  const messages: unknown[] = raw.messages;
  requireProof(messages.every(m => isObject(m) && m.cctpVersion === 2));
  const ledger = mayanLedger(intent.owner, intent.randomKey, intent.order !== undefined), o = intent.order;
  const u64 = (v: bigint) => word(v).slice(-16);
  const hook = o ? '0x03' + address(intent.recipient).slice(2) + o.tokenOut + u64(o.amountOutMin) + u64(0n) + u64(intent.redeemFee) + u64(o.refundFee) + u64(o.deadline) +
    '00'.repeat(33) : '0x01' + address(intent.recipient).slice(2) + '00'.repeat(8) + word(intent.redeemFee).slice(-16) + '00'.repeat(65);
  const body = '00000001' + bytes(MINT) + address(MAYAN).slice(2) + word(intent.amount) + bytes(ledger) + word(intent.maxFee) +
    word(0n) + word(0n) + hook.slice(2);
  const tail = bytes(CCTP_MESSENGER_PROGRAM) + address(MESSENGER).slice(2) + address(MAYAN).slice(2) + '000007d0000007d0' + body;
  const ours = (m: Record<string, unknown>) => typeof m.message === 'string' && m.message.length === 2 + 24 + 64 + tail.length &&
    m.message.startsWith('0x0000000100000005' + destination.domain.toString(16).padStart(8, '0')) && m.message.slice(90) === tail;
  // A message not yet attested carries no body to compare: wait for it rather than guess which one is ours.
  if (messages.some(m => isObject(m) && m.status !== 'complete')) {
    requireProof(messages.every(m => isObject(m) && (m.status === 'pending_confirmations' || m.status === 'complete')));
    return null;
  }
  requireProof(messages.length === 1 && messages.filter(m => isObject(m) && ours(m)).length === 1, 'MAYAN_MESSAGE_MISMATCH');
  const m = messages[0] as Record<string, unknown>;
  requireProof(typeof m.message === 'string' && typeof m.attestation === 'string' &&
    /^0x(?:[a-f0-9]{130})+$/.test(m.attestation) && m.attestation.length <= 2 + 130 * 16 && typeof m.eventNonce === 'string' &&
    /^0x[0-9a-f]{64}$/.test(m.eventNonce) && BigInt(m.eventNonce) > 0n && m.message.slice(26, 90) === m.eventNonce.slice(2), 'MAYAN_MESSAGE_MISMATCH');
  const burn = { nonce: m.eventNonce, messageSender: ledger, amount: intent.amount, recipient: intent.recipient, minimum: intent.minimum, maxFee: intent.maxFee, hook,
    destination: destination.chain };
  // Circle's own record of the destination mint, when present: a candidate only, verified like any other.
  const minted = typeof m.destinationMintTxHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(m.destinationMintTxHash) ? m.destinationMintTxHash.toLowerCase() : null;
  return { burn, body, message: m.message as string, attestation: m.attestation as string, destinationMintTxHash: minted };
}

export const MAYAN_CIRCLE_IRIS = 'https://iris-api.circle.com';
/** Read-only reconciliation. Only the pinned Base redemption accepting the exact Iris attestation
 * proves signature validity. A pending attestation or missing receipt cannot establish a refund.
 * `hash` null: stop after the attestation (its destination candidates are returned for observation). */
export async function verifyMayanDirectDelivery(source: SourceRpc, base: Rpc, circle: Pick<UniversalHttp, 'get'>,
  review: SigningReview, partial: string, signed: string, hash: string | null, iris = MAYAN_CIRCLE_IRIS) {
  let inner: unknown;
  const debit = await verifyMayanSourceDebit(async (method, args) => {
    const tx = await source(method, args);
    if (isObject(tx) && isObject(tx.meta)) inner = tx.meta.innerInstructions;
    return tx;
  }, review, partial, signed);
  if (!debit) return { kind: 'SOURCE_PENDING' as const };
  const lookup = async (query: string) => {
    const raw = await circle.get(`${iris}/v2/messages/${MAYAN_CCTP.sourceDomain}?${query}`);
    // Iris answers 404 until it has indexed the burn: the attestation is pending, not refused.
    return isObject(raw) && raw.__httpStatus === 404 ? null : raw;
  };
  const raw = await lookup('transactionHash=' + debit.signature);
  const proof = raw === null ? null : mayanDirectAttestation(raw, debit.signature, review);
  if (!proof) return { kind: 'ATTESTATION_PENDING' as const, debit };
  const { burn, body, message, attestation } = proof;
  // Circle's nonce index must name the same transaction and message: the association is unambiguous in both directions.
  const reverseRaw = await lookup('nonce=' + burn.nonce);
  const reverse = reverseRaw === null ? null : mayanDirectAttestation(reverseRaw, debit.signature, review);
  requireProof(isObject(reverseRaw) && reverseRaw.sourceTxHash === debit.signature && reverse?.message === message && reverse.attestation === attestation,
    'MAYAN_MESSAGE_MISMATCH');
  // The accounts of the message that landed: the reviewed ones, plus the assertion program where the wallet appended its checks.
  const landed = parseMessageV0(parseTransaction(fromBase64(signed)).message), keys = landed.staticKeys;
  requireProof(Array.isArray(inner));
  // KAN-158: the wallet may have put its checks before the deposit, so the burn is where this message has its bridge instruction (the last of Mayan's two), never at a fixed place.
  const bridgeIndex = decompileMessageV0(landed, {}).findLastIndex(ix => ix.programId === PROGRAM);
  const groups = inner.filter(g => isObject(g) && g.index === bridgeIndex);
  requireProof(groups.length === 1 && Array.isArray(groups[0].instructions));
  const instructions: unknown[] = groups[0].instructions;
  const vault = associatedTokenAddress(burn.messageSender, MINT, SPL, ATA);
  const spl = Buffer.alloc(9);
  spl[0] = 8; spl.writeBigUInt64LE(review.amount, 1);
  const domainLE = Buffer.alloc(4);
  domainLE.writeUInt32LE(mayanDestination(review.destination).domain);
  const send = Buffer.concat([anchor('send_message'), Buffer.from(domainLE.toString('hex') + address(MESSENGER).slice(2) +
    address(MAYAN).slice(2) + 'd0070000' + Buffer.from(Uint32Array.of(body.length / 2).buffer).toString('hex') + body, 'hex')]);
  const matches = (id: string, data: Buffer, accounts: Record<number, string>) => instructions.filter(i => {
    if (!isObject(i) || i.programIdIndex !== keys.indexOf(id) || i.data !== base58Encode(data) || !Array.isArray(i.accounts)) return false;
    const indexes = i.accounts;
    return Object.entries(accounts).every(([n, key]) => indexes[Number(n)] === keys.indexOf(key));
  }).length === 1;
  requireProof(matches(SPL, spl, { 0: vault, 1: MINT, 2: burn.messageSender }) &&
    matches(CORE, send, { 3: review.messageAccount, 4: CCTP_MESSENGER_PROGRAM }), 'MAYAN_BURN_MISMATCH');
  const attested = { debit, nonce: burn.nonce, message, attestation, destinationMintTxHash: proof.destinationMintTxHash };
  if (hash === null) return { kind: 'ATTESTED' as const, ...attested };
  requireProof(/^0x[0-9a-f]{64}$/.test(hash));
  const tx = await base('eth_getTransactionByHash', [hash]);
  if (!tx || isObject(tx) && tx.blockNumber === null) return { kind: 'DESTINATION_PENDING' as const, ...attested };
  const encode = (data: string) => word(BigInt(data.length / 2 - 1)) + data.slice(2).padEnd(Math.ceil((data.length - 2) / 64) * 64, '0');
  const first = encode(message);
  // A bridge is redeemed (`redeem(message, attestation)`); an order is fulfilled by its auction winner (`fulfillOrder(message, attestation, …)`) or
  // refunded (`refund(message, attestation)`): in every case the call's two leading byte arguments are exactly this message and attestation.
  const input = isObject(tx) ? hex(tx.input) : '', selector = input.slice(0, 10), args = input.slice(10);
  const at = (offset: string) => { const start = Number(BigInt('0x' + offset)) * 2; return '0x' + args.slice(start + 64, start + 64 + Number(BigInt('0x' + args.slice(start, start + 64))) * 2); };
  const allowed = review.order ? ['fulfillOrder(bytes,bytes,address,bytes)', 'refund(bytes,bytes)'] : ['redeem(bytes,bytes)'];
  requireProof(isObject(tx) && tx.hash === hash && hex(tx.to) === MAYAN && allowed.some(f => supplyTopic(f).slice(0, 10) === selector) && args.length >= 128 &&
    at(args.slice(0, 64)) === message && at(args.slice(64, 128)) === attestation &&
    (review.order !== undefined || input === supplyTopic('redeem(bytes,bytes)').slice(0, 10) + word(64n) + word(64n + BigInt(first.length / 2)) + first + encode(attestation)),
  'MAYAN_ATTESTATION_MISMATCH');
  await assertMayanDeployments(source, base, hex(tx.blockNumber), debit.slot, burn.destination);
  const delivery = await verifyMayanBaseSettlement(base, burn, hash, { blockHash: hex(tx.blockHash), blockNumber: hex(tx.blockNumber) });
  // A bridge is only ever delivered; an order is fulfilled (delivered) or, past its deadline, refunded to its recipient in the destination's USDC.
  requireProof(delivery.kind === 'DELIVERED' || review.order !== undefined, 'MAYAN_MINT_MISMATCH');
  // Circle's association of this finalized source transaction with the nonce is the accepted trust dependency (CCTP V2 assigns
  // nonces off chain); the nonce and the delivery transaction are claimed by exactly one run, so neither can settle two runs.
  return { kind: delivery.kind, ...attested, delivery: { ...delivery, blockHash: hex(tx.blockHash), blockNumber: Number(quantity(tx.blockNumber)) } };
}
