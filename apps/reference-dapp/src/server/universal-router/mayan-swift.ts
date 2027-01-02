// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 (P02): Mayan Swift V2 from Solana inside the universal router, beside FAST_MCTP and Relay.
 *
 * Mayan's quote API offers Swift for every Solana → Base / Arbitrum One / Ethereum pair FloFi serves, including inputs that are not USDC (a Solana
 * swap into the order's locked token, built by the official SDK). The trust model is Mayan's own (PR #306): the owner locks the input in a Swift
 * order on the pinned Solana program; a solver fulfils the order's exact parameters on the pinned Swift EVM contract, which emits the order hash.
 *
 *  Quote    the order is FloFi's: its random key is the quote id and 16 bytes of FloFi entropy (the SDK's `memoHex`), so the order hash, the state
 *           account and the committed `init_order` instruction are fixed when the route is normalized and re-derived from the route at every step.
 *  Review   official deployments are re-checked (Swift V2, the CPI proxy and the fee manager: loader state, upgrade authority, code hash; the
 *           destination's Swift contract code). FloFi builds the transaction exactly as the official SDK (`@mayanfinance/swap-sdk` 16.2.0
 *           `createSwiftFromSolanaInstructions`) does — for another input, from the swap Mayan's API returns (`get-swap/solana`), decoded and
 *           validated as the SDK validates it (parity: testdata/universal/mayan-swift-sdk-parity-2026-12-15.json). It is accepted only if its last
 *           instruction is exactly the committed order, every program is allowlisted, the owner is the only signer, and the simulation debits
 *           exactly the input, moves no more of the owner's SOL than the order's rent allows, and locks at least the order's minimum.
 *  Observe  the finalized owner-signed transaction debits exactly the input and locks it in this order's state account.
 *  Settle   a destination transaction, final, where the pinned Swift contract emits `OrderFulfilled` for exactly this order hash and the
 *           recipient's net credit of the output is at least the reviewed minimum. Mayan's status only nominates candidates.
 *  Refund   an order nobody fulfils before its deadline is refunded on Solana by the pinned Swift program from this order's state account to the
 *           owner, in the locked token (less Mayan's cancel and refund fees). Proven like a delivery; never claimed from a status alone.
 */
import { associatedTokenAddress, base58Encode, compileMessageV0, decodeSplTokenAccount, erc7710, estimateFee, findProgramAddress, fromBase64, publicKeyBytes,
  readSolanaAccounts, serializeMessageV0, simulateSolanaMessage, solanaMessageHash, toBase64, unsignedTransactionBytes, verifyLookupTables, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID,
  SOLANA_SYSTEM_PROGRAM_ID, SOLANA_TOKEN_PROGRAM_ID, type LookupTables, type SolanaInstruction, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_MAINNET, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import type { Rpc } from '../public-testnet-service.ts';
import { bridgeFeeCeiling } from '../../domain/bridge-fee-authorization.ts';
import { providerHttpError, type UniversalHttp, type UniversalHttpOptions } from './http.ts';
import type { ProviderStatusHint } from './relay-provider.ts';
import type { DestinationDelivery, RefundRecord, SolanaReviewSource } from './types.ts';
import { anchor, mayanDestination } from './mayan-cctp.ts';
import { mayanOrderMinimum } from './mayan-evm.ts';
import { evmCanonicalReceipt, evmCodeSha256, evmNativeMovements, evmSafeHead, hex, isObject, quantity, sha256Hex, tag } from './evm-chain.ts';
import { solanaCredit, solanaFinalizedTransaction, solanaSimulationFailure } from './solana-chain.ts';

const fail = (code: string, cause?: unknown): never => { throw new Error(code, cause === undefined ? undefined : { cause }); };

export const MAYAN_SWIFT_PROTOCOL = 'mayan-swift';
export const MAYAN_SWIFT_KIND = 'MAYAN_SWIFT_V2' as const;
export const MAYAN_SWIFT_PROOF = 'MAYAN_SWIFT_V2_V1' as const;
/** Mayan Swift V2 (Solana), its CPI proxy (immutable) and fee manager, from the official SDK 16.2.0 `addresses` and docs.mayan.finance. */
export const MAYAN_SWIFT_V2_PROGRAM = 'mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny';
export const MAYAN_CPI_PROXY = 'D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa';
export const MAYAN_FEE_MANAGER_PROGRAM = '5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ';
/**
 * The Swift V2 EVM contract that fulfils Solana orders: the same address on Base, Arbitrum One and Ethereum, observed emitting `OrderFulfilled` for
 * recorded mainnet orders on all three (testdata/universal/mayan-swift-*.json). Not a proxy; its runtime code differs per chain (immutables).
 */
export const MAYAN_SWIFT_EVM = '0xd78d199f8c402e7b5cc2abe278df0412400a3bae';
export const MAYAN_SWIFT_EVM_CODE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  'eip155:8453': '3501799ec584fef05261d242d01f92044d11bfe2f657559108a78010f6aa3a0f',
  'eip155:42161': '11d9b6b6f6f32dfe118ffac138fad35ae3dab4ae4a3d6824ced806bf0c1d7c0b',
  'eip155:1': '9976cda8f8a619ffbbef429acea82321861139fd71442774e235e4adbf340e6f' });
/** keccak256("OrderFulfilled(bytes32,uint64,uint256)"): key (the order hash), sequence, net amount — none indexed. */
export const SWIFT_ORDER_FULFILLED = erc7710.keccakHex('OrderFulfilled(bytes32,uint64,uint256)');
const ERC20_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const JUPITER_V6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
/** The SDK's other source-swap aggregators (`TITAN_PROGRAM_ID`, `DFLOW_PROGRAM_ID`) and Mayan's Solana lookup table (`LOOKUP_TABLE_SOLANA`). */
const TITAN = 'T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT', DFLOW = 'DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH';
export const MAYAN_SWIFT_LOOKUP_TABLE = 'Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
/** At most this much of the owner's SOL beyond the input and the network fee: the order's state and token accounts and a swap's temporary accounts. */
export const MAYAN_SWIFT_MAX_RENT_LAMPORTS = 10_000_000n;
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const ZERO_EVM = '0x0000000000000000000000000000000000000000';
/** Wormhole chain ids the Swift order names (Solana 1; the destinations FloFi serves). */
const WORMHOLE: Readonly<Record<string, number>> = Object.freeze({ 'eip155:8453': 30, 'eip155:42161': 23, 'eip155:1': 2 });
/**
 * Program, ProgramData, deployment slot, upgrade authority (null: immutable) and code hash, read from mainnet on 2026-12-15. Swift V2 and the fee
 * manager are upgradeable by Mayan's authority (the same authority already pinned for FAST_MCTP): any upgrade is an unexpected contract until reviewed.
 */
const SWIFT_PROGRAMS = [
  [MAYAN_SWIFT_V2_PROGRAM, 'BxrqnZ1VQ42HBgcQcjxX52Rtd7iSqbQqpcU5v8Z2goPc', 432030758, 'CdzQ3EsNGEzu5K9w1RG9m1rPW6gbckV823VWDJ9ghkdr', '01640d60a772f7e49b31d0f4edf5f71f47d6e6e8b2861b616bd2af37406b4815'],
  [MAYAN_CPI_PROXY, '5VeCd7QKVbtHzfReKZCN3PGBXXE4LcgGbW3pJBVnFMjd', 373814760, null, '361711aaef59ea5051851502607e5afedcb42ac3decdef5af07932cca207fc4c'],
  [MAYAN_FEE_MANAGER_PROGRAM, '8mR5FeH4FVF7SmrkysxtnDyEehFRJrzYsuTAQNH5tHDM', 435726317, 'CdzQ3EsNGEzu5K9w1RG9m1rPW6gbckV823VWDJ9ghkdr', '3c97593adfe84cb623984daa14ba606fdb0f61022c0ff951000b48fa148a6da9'],
] as const;
export const MAYAN_SWIFT_PROGRAM_PIN = Object.freeze({ id: SWIFT_PROGRAMS[0][0], programData: SWIFT_PROGRAMS[0][1], deploymentSlot: SWIFT_PROGRAMS[0][2],
  authority: SWIFT_PROGRAMS[0][3] });

const u64 = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 0xffff_ffff_ffff_ffffn ? BigInt(v) : null;
const le64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const be64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(v); return b; };
const word = (hex32: string) => Buffer.from(hex32.replace(/^0x/, '').padStart(64, '0'), 'hex');

/** The terms one Swift order commits to: everything `init_order` writes and the order hash covers. */
export type MayanSwiftOrder = Readonly<{
  owner: string; recipient: string; destination: string;
  /** The token the order locks on Solana: the input itself, or the token an SDK-built swap converts the input into. */
  lockedMint: string; lockedNative: boolean; lockedDecimals: number;
  /** The owner's input, in its own units, and the least the order locks (equal without a swap). */
  amount: bigint; amountInMin: bigint;
  /** 32-byte output token (zero: the destination's native coin) and the on-chain minimum at 8-decimal precision. */
  tokenOut: string; amountOutMin: bigint;
  cancelFee: bigint; refundFee: bigint; deadline: bigint; auctionMode: number; protocolBps: number;
  /** quote id (16 bytes, left-padded) followed by 16 bytes of FloFi entropy. */
  randomKey: string;
}>;
export const mayanSwiftWormholeChain = (chain: string) => WORMHOLE[chain] ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');

/**
 * The order hash exactly as Swift V2 computes it (payload type 1, no custom payload): the key the destination contract emits. FloFi's orders name
 * no referrer (32 zero bytes); `referrer` exists so recorded third-party orders can be reproduced byte for byte in tests.
 */
export function mayanSwiftOrderHash(o: MayanSwiftOrder, referrer = '00'.repeat(32)): string {
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const tokenIn = o.lockedNative ? Buffer.alloc(32) : Buffer.from(publicKeyBytes(o.lockedMint));
  const data = Buffer.concat([Buffer.from([1]), Buffer.from(publicKeyBytes(o.owner)), u16(1), tokenIn, word(o.recipient), u16(mayanSwiftWormholeChain(o.destination)),
    word(o.tokenOut), be64(o.amountOutMin), be64(0n), be64(o.cancelFee), be64(o.refundFee), be64(o.deadline), word(referrer), Buffer.from([0, o.protocolBps, o.auctionMode]),
    word(o.randomKey), Buffer.alloc(32)]);
  if (data.length !== 272) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  return erc7710.keccakHex(data);
}
/** The order's accounts: its state (seeds STATE_SOURCE, hash, destination chain), the state's token account and the owner's account of the locked mint. */
export function mayanSwiftAccounts(o: MayanSwiftOrder, orderHash = mayanSwiftOrderHash(o)) {
  const chain = Buffer.alloc(2); chain.writeUInt16LE(mayanSwiftWormholeChain(o.destination));
  const state = findProgramAddress([Buffer.from('STATE_SOURCE'), word(orderHash), chain], MAYAN_SWIFT_V2_PROGRAM);
  const mint = o.lockedNative ? WRAPPED_SOL : o.lockedMint;
  return { orderHash, state, mint, stateAccount: associatedTokenAddress(state, mint, SOLANA_TOKEN_PROGRAM_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID),
    relayerAccount: associatedTokenAddress(o.owner, mint, SOLANA_TOKEN_PROGRAM_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID) };
}
/** `init_order` (the SDK's `InitSwiftLayout`, V2, the owner its own relayer) inside Mayan's CPI proxy: the instruction a route commits to. */
export function mayanSwiftInitInstruction(o: MayanSwiftOrder, referrer = '00'.repeat(32)): SolanaInstruction {
  const a = mayanSwiftAccounts(o, mayanSwiftOrderHash(o, referrer));
  const data = Buffer.concat([anchor('init_order'), le64(o.amountInMin), Buffer.from([o.lockedNative ? 1 : 0]), le64(0n), word(o.recipient),
    Buffer.from([mayanSwiftWormholeChain(o.destination) & 0xff, mayanSwiftWormholeChain(o.destination) >> 8]), word(o.tokenOut), le64(o.amountOutMin), le64(0n),
    le64(o.cancelFee), le64(o.refundFee), le64(o.deadline), word(referrer), Buffer.from([0, o.protocolBps, o.auctionMode]), word(o.randomKey)]);
  if (data.length !== 198) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const ro = (pubkey: string) => ({ pubkey, isSigner: false, isWritable: false }), rw = (pubkey: string) => ({ pubkey, isSigner: false, isWritable: true });
  return { programId: MAYAN_CPI_PROXY, data, accounts: [ro(MAYAN_SWIFT_V2_PROGRAM), ro(o.owner), { pubkey: o.owner, isSigner: true, isWritable: true }, rw(a.state),
    rw(a.stateAccount), rw(a.relayerAccount), ro(MAYAN_SWIFT_V2_PROGRAM), ro(a.mint), ro(MAYAN_FEE_MANAGER_PROGRAM), ro(SOLANA_TOKEN_PROGRAM_ID), ro(SOLANA_SYSTEM_PROGRAM_ID)] };
}
/**
 * A landed (decompiled) instruction against FloFi's: the same program, data and account sequence. A compiled message holds each key once with its
 * flags merged across every use (the owner is the order's refund address and its signing relayer), so each account carries its key's merged flags.
 */
export function sameCompiledInstruction(landed: SolanaInstruction, ours: SolanaInstruction): boolean {
  const merged = new Map<string, { isSigner: boolean; isWritable: boolean }>();
  for (const a of ours.accounts) {
    const m = merged.get(a.pubkey) ?? { isSigner: false, isWritable: false };
    merged.set(a.pubkey, { isSigner: m.isSigner || a.isSigner, isWritable: m.isWritable || a.isWritable });
  }
  return landed.programId === ours.programId && Buffer.from(landed.data).equals(Buffer.from(ours.data)) && landed.accounts.length === ours.accounts.length &&
    landed.accounts.every((x, i) => x.pubkey === ours.accounts[i]!.pubkey && x.isSigner === merged.get(x.pubkey)!.isSigner && x.isWritable === merged.get(x.pubkey)!.isWritable);
}
const sameInstruction = (a: SolanaInstruction, b: SolanaInstruction) => a.programId === b.programId && Buffer.from(a.data).equals(Buffer.from(b.data)) &&
  a.accounts.length === b.accounts.length && a.accounts.every((x, i) => x.pubkey === b.accounts[i]!.pubkey && x.isSigner === b.accounts[i]!.isSigner && x.isWritable === b.accounts[i]!.isWritable);

/** The route's own Swift order, re-derived: the committed instruction and the order id must be exactly FloFi's construction of these terms. */
export function mayanSwiftRouteOrder(route: UniversalRoute): MayanSwiftOrder & ReturnType<typeof mayanSwiftAccounts> & { readonly quote: Readonly<Record<string, unknown>> } {
  const d = route.order.orderData as Record<string, unknown>;
  if (route.provider !== 'mayan' || route.order.kind !== MAYAN_SWIFT_KIND || route.source.ecosystem !== 'SOLANA' || route.sourceChain !== SOLANA_MAINNET ||
      d.mode !== 'SWIFT' || route.order.solver !== MAYAN_SWIFT_EVM || route.order.depository !== MAYAN_SWIFT_V2_PROGRAM || !isObject(d.quote)) return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const out = route.outputToken;
  const o: MayanSwiftOrder = { owner: route.depositor, recipient: route.recipient, destination: route.destinationChain,
    lockedMint: typeof d.lockedMint === 'string' ? d.lockedMint : fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'), lockedNative: d.lockedNative === true,
    lockedDecimals: Number.isSafeInteger(d.lockedDecimals) ? d.lockedDecimals as number : fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    amount: BigInt(route.inputAmount), amountInMin: u64(d.amountInMin) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    tokenOut: out.kind === 'NATIVE' ? '0'.repeat(64) : out.address!.toLowerCase().slice(2).padStart(64, '0'),
    amountOutMin: u64(d.amountOutMin) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'), cancelFee: u64(d.cancelFee) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    refundFee: u64(d.refundFee) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'), deadline: u64(d.deadline) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    auctionMode: Number.isInteger(d.auctionMode) && (d.auctionMode as number) >= 0 && (d.auctionMode as number) <= 255 ? d.auctionMode as number : fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    protocolBps: Number.isInteger(d.protocolBps) && (d.protocolBps as number) >= 0 && (d.protocolBps as number) <= 255 ? d.protocolBps as number : fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    randomKey: typeof d.randomKey === 'string' && /^[0-9a-f]{64}$/.test(d.randomKey) ? d.randomKey : fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID') };
  // Without a swap the order locks the input itself, exactly; with one, at least the SDK swap's minimum of the locked token.
  const swapped = route.inputToken.kind === 'NATIVE' ? !o.lockedNative : o.lockedNative || o.lockedMint !== route.inputToken.address;
  if (!swapped && o.amountInMin !== o.amount || o.amountInMin <= o.cancelFee + o.refundFee || o.amountOutMin <= 0n ||
      route.minimumOutput !== mayanOrderMinimum(o.amountOutMin, out.decimals).toString() || route.order.deadline !== Number(o.deadline)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  let accounts: ReturnType<typeof mayanSwiftAccounts>, init: SolanaInstruction;
  try { accounts = mayanSwiftAccounts(o); init = mayanSwiftInitInstruction(o); } catch { return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); }
  const ix = route.source.instruction;
  const committed: SolanaInstruction = { programId: ix.programId, data: Buffer.from(ix.data.slice(2), 'hex'), accounts: ix.accounts.map(a => ({ ...a })) };
  const refund = route.order.refunds[0];
  if (route.order.orderId !== accounts.orderHash || d.state !== accounts.state || !sameInstruction(committed, init) || route.order.refunds.length !== 1 ||
      refund!.chainId !== SOLANA_MAINNET || refund!.recipient !== o.owner || refund!.currency !== (o.lockedNative ? 'native' : o.lockedMint)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  return { ...o, ...accounts, quote: d.quote as Record<string, unknown> };
}

// --- Review -------------------------------------------------------------------------------------------------------------------------------

/** Builds a route's Swift order instructions (no compute budget) and the lookup tables they use; `createMayanSwiftBuilder` is FloFi's. */
export type MayanSwiftBuilder = (order: ReturnType<typeof mayanSwiftRouteOrder>) =>
  Promise<{ readonly instructions: readonly SolanaInstruction[]; readonly lookupTables: readonly string[] }>;
/** Programs a Swift transaction may invoke directly, and through Mayan's CPI proxy (the proxied program is its first account). */
const DIRECT = new Set([MAYAN_CPI_PROXY, JUPITER_V6, TITAN, DFLOW]);
const PROXIED = new Set([SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, SOLANA_TOKEN_PROGRAM_ID, TOKEN_2022, SOLANA_SYSTEM_PROGRAM_ID, MAYAN_SWIFT_V2_PROGRAM]);
/** The SDK's `sandwichInstructionInCpiProxy`: the proxied program becomes the first (read-only) account of a CPI proxy instruction. */
const proxied = (ix: SolanaInstruction): SolanaInstruction => ({ programId: MAYAN_CPI_PROXY, data: ix.data,
  accounts: [{ pubkey: ix.programId, isSigner: false, isWritable: false }, ...ix.accounts] });
const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

/**
 * FloFi's Swift transaction, exactly as the official SDK builds it for a quote that is not gasless and carries no custom payload. Without a swap:
 * the order's token account (created idempotently, paid by the owner), the owner's input moved into it (native SOL: transferred and synced),
 * and `init_order`. With a swap: Mayan's `get-swap/solana` (the SDK's `getSwapSolana`, through FloFi's bounded HTTP client), decoded, its
 * payers set to the owner and validated as the SDK's `validateJupSwap` does (the swap's destination must be the order's token account), then
 * the same `init_order`. A swap cleanup must close to the owner (stricter than the SDK).
 */
export function createMayanSwiftBuilder(config: { readonly http: Pick<UniversalHttp, 'get'>; readonly api: string; readonly sdkVersion: string;
  readonly options?: UniversalHttpOptions }): MayanSwiftBuilder {
  return async o => {
    const q = o.quote, fromToken = isObject(q.fromToken) ? q.fromToken : {}, init = mayanSwiftInitInstruction(o);
    if (fromToken.contract === q.swiftInputContract) {
      const ata: SolanaInstruction = { programId: SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, data: Uint8Array.from([1]), accounts: [meta(o.owner, true, true),
        meta(o.stateAccount, false, true), meta(o.state, false, false), meta(o.mint, false, false), meta(SOLANA_SYSTEM_PROGRAM_ID, false, false), meta(SOLANA_TOKEN_PROGRAM_ID, false, false)] };
      const move: SolanaInstruction[] = o.lockedNative
        ? [{ programId: SOLANA_SYSTEM_PROGRAM_ID, data: Uint8Array.from([2, 0, 0, 0, ...le64(o.amount)]), accounts: [meta(o.owner, true, true), meta(o.stateAccount, false, true)] },
          { programId: SOLANA_TOKEN_PROGRAM_ID, data: Uint8Array.from([17]), accounts: [meta(o.stateAccount, false, true)] }]
        : [{ programId: SOLANA_TOKEN_PROGRAM_ID, data: Uint8Array.from([3, ...le64(o.amount)]), accounts: [meta(o.relayerAccount, false, true), meta(o.stateAccount, false, true),
          meta(o.owner, true, false)] }];
      return { instructions: [proxied(ata), ...move.map(proxied), init], lookupTables: [MAYAN_SWIFT_LOOKUP_TABLE] };
    }
    if (q.minMiddleAmount === undefined || q.minMiddleAmount === null) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const params: Record<string, unknown> = { minMiddleAmount: q.minMiddleAmount, middleToken: q.swiftInputContract, userWallet: o.owner, destinationWallet: o.recipient,
      slippageBps: q.slippageBps, fromToken: fromToken.contract, amountIn64: q.effectiveAmountIn64, depositMode: 'SWIFT', fillMaxAccounts: false, chainName: 'solana',
      userLedger: o.state, maxSwapAccounts: q.maxSwapAccounts, maxSwapDataLength: q.maxSwapDataLength, sdkVersion: config.sdkVersion };
    const query = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && !Array.isArray(v))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    const raw = await config.http.get(`${config.api}/get-swap/solana?${query}`, undefined, config.options);
    if (providerHttpError(raw) || !isObject(raw)) fail('MAYAN_SWAP_UNAVAILABLE');
    const swap = mayanSwiftSwap(raw as Record<string, unknown>, o.owner, o.stateAccount);
    return { instructions: [...swap.setup.map(proxied), swap.swap, ...swap.cleanup ? [proxied(swap.cleanup)] : [], init],
      lookupTables: [MAYAN_SWIFT_LOOKUP_TABLE, ...swap.lookupTables] };
  };
}
/** One instruction of Mayan's swap answer (`deserializeInstructionInfo`): a program, its accounts and base64 data. */
function instructionInfo(value: unknown): SolanaInstruction {
  if (!isObject(value) || typeof value.programId !== 'string' || !Array.isArray(value.accounts) || value.accounts.length > 64 || typeof value.data !== 'string' ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(value.data)) return fail('MAYAN_SWAP_UNAVAILABLE');
  const key = (v: unknown) => { try { publicKeyBytes(String(v)); return String(v); } catch { return fail('MAYAN_SWAP_UNAVAILABLE'); } };
  return { programId: key(value.programId), data: Uint8Array.from(Buffer.from(value.data, 'base64')), accounts: value.accounts.map(a => isObject(a) && typeof a.isSigner === 'boolean' &&
    typeof a.isWritable === 'boolean' ? meta(key(a.pubkey), a.isSigner, a.isWritable) : fail('MAYAN_SWAP_UNAVAILABLE')) };
}
const discriminator = (name: string) => anchor(name).toString('hex');
/**
 * Mayan's swap answer, decoded and validated exactly as the SDK's `decentralizeClientSwapInstructions` and `validateJupSwap` do: setup payers set to
 * the owner; at most six setup instructions, each an ATA creation, a token sync-native, or a SOL transfer into the owner's wrapped-SOL account;
 * a compute budget price no higher than 0.1 SOL per million units; the swap instruction of Jupiter, Titan or DFlow whose destination account is
 * the order's token account; a cleanup that only closes an account, here to the owner.
 */
export function mayanSwiftSwap(raw: Record<string, unknown>, owner: string, stateAccount: string) {
  const list = (v: unknown) => v === undefined || v === null ? [] : Array.isArray(v) ? v.map(instructionInfo) : fail('MAYAN_SWAP_UNAVAILABLE');
  const payer = (ix: SolanaInstruction) => {
    const data = Buffer.from(ix.data).toString('hex');
    const create = ix.programId === SOLANA_SYSTEM_PROGRAM_ID && data.startsWith('00000000') || ix.programId === SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID;
    return create && ix.accounts.length > 0 ? { ...ix, accounts: [{ ...ix.accounts[0]!, pubkey: owner }, ...ix.accounts.slice(1)] } : ix;
  };
  const budget = list(raw.computeBudgetInstructions), setup = list(raw.setupInstructions).map(payer), swap = instructionInfo(raw.swapInstruction);
  const cleanup = raw.cleanupInstruction ? instructionInfo(raw.cleanupInstruction) : null;
  for (const ix of budget) {
    if (ix.programId !== COMPUTE_BUDGET || ix.data[0] === 3 && Buffer.from(ix.data).readBigUInt64LE(1) > 100_000_000n) fail('MAYAN_SWAP_UNAVAILABLE');
  }
  if (setup.length > 6) fail('MAYAN_SWAP_UNAVAILABLE');
  const wrapped = associatedTokenAddress(owner, WRAPPED_SOL, SOLANA_TOKEN_PROGRAM_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  for (const ix of setup) {
    const d = Buffer.from(ix.data);
    const ok = ix.programId === SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID ? d.length === 0 || d.length === 1 && d[0] === 1
      : ix.programId === SOLANA_SYSTEM_PROGRAM_ID ? d.length >= 4 && d.readUInt32LE() === 2 && ix.accounts[1]?.pubkey === wrapped
      : (ix.programId === SOLANA_TOKEN_PROGRAM_ID || ix.programId === TOKEN_2022) && d.length === 1 && d[0] === 17;
    if (!ok) fail('MAYAN_SWAP_UNAVAILABLE');
  }
  const d = Buffer.from(swap.data).subarray(0, 8).toString('hex'), keys = swap.accounts.map(a => a.pubkey);
  const destination = swap.programId === JUPITER_V6 ? (d === discriminator('shared_accounts_route') ? keys[6] : d === discriminator('shared_accounts_route_v2') ? keys[5]
      : d === discriminator('route') ? keys[4] : d === discriminator('route_v2') ? keys[7] : null)
    : swap.programId === TITAN ? (swap.data[0] === 42 ? keys[4] : d === discriminator('swap_route_v2') ? keys[5] : null)
    : swap.programId === DFLOW ? (d === discriminator('swap_with_destination') ? keys[4] : null) : null;
  if (!destination || destination !== stateAccount) fail('MAYAN_SWAP_UNAVAILABLE');
  if (cleanup && (cleanup.programId !== SOLANA_TOKEN_PROGRAM_ID && cleanup.programId !== TOKEN_2022 || cleanup.data.length !== 1 || cleanup.data[0] !== 9 ||
      cleanup.accounts[1]?.pubkey !== owner)) fail('MAYAN_SWAP_UNAVAILABLE');
  const tables = raw.addressLookupTableAddresses === undefined || raw.addressLookupTableAddresses === null ? [] : Array.isArray(raw.addressLookupTableAddresses) &&
    raw.addressLookupTableAddresses.length <= 8 && raw.addressLookupTableAddresses.every(t => typeof t === 'string') ? raw.addressLookupTableAddresses as string[] : fail('MAYAN_SWAP_UNAVAILABLE');
  tables.forEach(t => publicKeyBytes(t));
  return { setup, swap, cleanup, lookupTables: tables };
}
/** Measurement ceiling for a Swift order with an SDK swap (Jupiter); the reviewed limit is the measured use plus margin. */
const MEASURE_UNITS = 1_000_000;
/** KAN-158: the reviewed fee of an order (one signature) and the most it authorizes, `spare` being the owner's SOL beside everything else the order takes of it. */
export function mayanSwiftNetworkFee(units: number, computeUnitPrice: string, spare: bigint): { fee: bigint; maximumFee: bigint } {
  const fee = BigInt(estimateFee(units, computeUnitPrice, '5000'));
  return { fee, maximumFee: bridgeFeeCeiling(BigInt(estimateFee(MEASURE_UNITS, computeUnitPrice, '5000')), fee, spare) };
}
const computeBudget = (units: number, price: string): SolanaInstruction[] => [
  { programId: COMPUTE_BUDGET, accounts: [], data: Uint8Array.from([2, ...new Uint8Array(new Uint32Array([units]).buffer)]) },
  ...price !== '0' ? [{ programId: COMPUTE_BUDGET, accounts: [], data: Uint8Array.from([3, ...le64(BigInt(price))]) }] : [] ];

/**
 * The SDK's instructions, accepted only in FloFi's shape: its compute budget dropped (FloFi measures and sets its own), the committed order last
 * and exactly once, every other instruction an allowlisted program (Jupiter's swap directly; ATA, token and system setup through the proxy), and
 * the owner the only signer anywhere.
 */
export function mayanSwiftInstructions(built: readonly SolanaInstruction[], init: SolanaInstruction, owner: string): SolanaInstruction[] {
  const body = built.filter(ix => ix.programId !== COMPUTE_BUDGET);
  const last = body.at(-1);
  if (!last || !sameInstruction(last, init)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  for (const ix of body.slice(0, -1)) {
    const proxied = ix.programId === MAYAN_CPI_PROXY ? ix.accounts[0]?.pubkey : null;
    if (!DIRECT.has(ix.programId) || proxied !== null && (!proxied || !PROXIED.has(proxied) || proxied === MAYAN_SWIFT_V2_PROGRAM)) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  }
  if (body.some(ix => ix.accounts.some(a => a.isSigner && a.pubkey !== owner))) fail('UNIVERSAL_ROUTE_SIGNER_INVALID');
  return body;
}

export type MayanSwiftReview = { readonly orderHash: string; readonly state: string; readonly stateAccount: string; readonly lookupTables: LookupTables };
/** Compiles (with the SDK's instructions), simulates and checks the exact Swift transaction of a route. Returns the Review's Solana source. */
export async function buildMayanSwiftSource(solana: SolanaRpc, route: UniversalRoute, computeUnitPrice: string, builder: MayanSwiftBuilder):
  Promise<{ source: SolanaReviewSource; networkFee: string }> {
  const o = mayanSwiftRouteOrder(route), owner = o.owner, native = route.inputToken.kind === 'NATIVE';
  const ownerToken = native ? null : associatedTokenAddress(owner, route.inputToken.address!, SOLANA_TOKEN_PROGRAM_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  const keys = [owner, ...ownerToken ? [ownerToken] : [], o.stateAccount];
  const before = await readSolanaAccounts(solana, keys);
  const ownerAccount = before.accounts[0] ?? fail('UNIVERSAL_OWNER_NOT_WALLET', { ownerAccount: 'ABSENT' });
  if (ownerAccount.owner !== SOLANA_SYSTEM_PROGRAM_ID || ownerAccount.data.length) fail('UNIVERSAL_OWNER_NOT_WALLET', { ownerAccount: 'NOT_A_WALLET' });
  if (before.accounts.at(-1)) fail('UNIVERSAL_ORDER_IN_FLIGHT_SIMULATE_AGAIN'); // this order's state account already exists: never lock twice
  const tokenAmount = (a: (typeof before.accounts)[number]) => a && a.owner === SOLANA_TOKEN_PROGRAM_ID && a.data.length >= 165 ? decodeSplTokenAccount(a.data, false).amount : 0n;
  const balance = native ? ownerAccount.lamports : tokenAmount(before.accounts[1] ?? null);
  if (balance < o.amount) fail(native ? 'UNIVERSAL_INSUFFICIENT_NATIVE' : 'UNIVERSAL_INSUFFICIENT_TOKEN');
  const built = await builder(o).catch((cause: unknown) => {
    const code = cause instanceof Error ? cause.message : '';
    // A provider outage is unavailability; anything else Mayan's answer contained is this route's own refusal.
    return fail(/^(UNIVERSAL_PROVIDER_|PUBLIC_RPC_)/.test(code) ? code : /^MAYAN_[A-Z_]+$/.test(code) ? code : 'UNIVERSAL_ROUTE_TRANSACTION_INVALID', cause);
  });
  const body = mayanSwiftInstructions(built.instructions, mayanSwiftInitInstruction(o), owner);
  // FloFi reads every lookup table itself (owned by the lookup-table program, active); the SDK's own read is not trusted.
  const tables = await verifyLookupTables(solana, [...new Set(built.lookupTables)]);
  const latest = await solana('getLatestBlockhash', [{ commitment: 'confirmed' }]) as { value?: { blockhash?: unknown; lastValidBlockHeight?: unknown } } | null;
  const blockhash = typeof latest?.value?.blockhash === 'string' ? latest.value.blockhash : fail('SOLANA_RPC_INVALID');
  const lastValidBlockHeight = Number.isSafeInteger(latest?.value?.lastValidBlockHeight) ? latest!.value!.lastValidBlockHeight as number : fail('SOLANA_RPC_INVALID');
  const compile = (units: number) => serializeMessageV0(compileMessageV0(owner, [...computeBudget(units, computeUnitPrice), ...body], blockhash, tables));
  const simulate = async (message: Uint8Array) => {
    try { return await simulateSolanaMessage(solana, message, keys, 'UNIVERSAL'); }
    catch (cause) { return fail(solanaSimulationFailure(cause), cause); }
  };
  const measured = await simulate(compile(MEASURE_UNITS));
  const units = Math.min(MEASURE_UNITS, Math.ceil(measured.unitsConsumed * 1.2) + 10_000);
  const message = compile(units);
  if (unsignedTransactionBytes(message).length > 1_232) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const simulated = await simulate(message), after = simulated.accounts;
  const ownerAfter = after[0]?.lamports ?? 0n, locked = tokenAmount(after.at(-1) ?? null);
  // The owner's input leaves exactly; the order locks at least its own minimum (exactly the input without a swap).
  const debit = native ? ownerAccount.lamports - ownerAfter : balance - tokenAmount(after[1] ?? null);
  if (native ? debit < o.amount : debit !== o.amount) fail('UNIVERSAL_SIMULATED_DEBIT_MISMATCH');
  if (locked < o.amountInMin || (o.amountInMin === o.amount && locked !== o.amount)) fail('UNIVERSAL_SIMULATED_DEBIT_MISMATCH');
  // One signature plus the priority fee; rent of the order's state and its token account (and any swap setup) is what the owner's SOL pays beyond,
  // bounded: no instruction may move more of the owner's SOL than that.
  const rent = (native ? debit - o.amount : ownerAccount.lamports - ownerAfter), paid = rent > 0n ? rent : 0n;
  const { fee, maximumFee } = mayanSwiftNetworkFee(units, computeUnitPrice, ownerAccount.lamports - paid - (native ? o.amount : 0n));
  if (rent > MAYAN_SWIFT_MAX_RENT_LAMPORTS + fee) fail('UNIVERSAL_SIMULATED_DEBIT_MISMATCH');
  if (ownerAccount.lamports < fee + rent + (native ? o.amount : 0n)) fail('UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES');
  const unsigned = toBase64(unsignedTransactionBytes(message));
  const source: SolanaReviewSource = { ecosystem: 'SOLANA', slot: before.slot, balance: balance.toString(), lamports: ownerAccount.lamports.toString(),
    program: { ...MAYAN_SWIFT_PROGRAM_PIN }, message: toBase64(message), messageHash: solanaMessageHash(message), unsignedTransaction: unsigned, blockhash,
    lastValidBlockHeight, computeUnitLimit: units, computeUnitPrice, estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee.toString(), vaultTokenCreationLamports: paid.toString(),
    simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'simulateTransaction', slot: before.slot, unitsConsumed: simulated.unitsConsumed, orderId: route.order.orderId,
      ownerDebit: (native ? o.amount : debit).toString(), notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] },
    mayanSwift: { orderHash: o.orderHash, state: o.state, stateAccount: o.stateAccount, lookupTables: tables } };
  return { source, networkFee: (maximumFee + paid).toString() };
}

/** The finalized source transaction: its bytes are the submitted ones; a failure is a revert; a landed one debits exactly the input and locks this order. */
export async function mayanSwiftSourceLanded(solana: SolanaRpc, route: UniversalRoute, signature: string, signed: string):
  Promise<{ status: 'FINALIZED'; slot: number; timestamp: number | null; ownerDebit: bigint; fee: bigint; contentHash: string } | { status: 'REVERTED'; slot: number; fee: bigint } | null> {
  const t = await solanaFinalizedTransaction(solana, signature);
  if (!t) return null;
  if (toBase64(t.bytes) !== Buffer.from(fromBase64(signed, 4096)).toString('base64')) fail('UNIVERSAL_TRANSACTION_MISMATCH');
  if (t.err !== null) return { status: 'REVERTED', slot: t.slot, fee: t.fee };
  const o = mayanSwiftRouteOrder(route), init = mayanSwiftInitInstruction(o);
  const orders = t.instructions.filter(ix => ix.programId === MAYAN_CPI_PROXY && ix.accounts[0]?.pubkey === MAYAN_SWIFT_V2_PROGRAM);
  if (orders.length !== 1 || !sameCompiledInstruction(orders[0]!, init)) fail('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
  const native = route.inputToken.kind === 'NATIVE';
  const debit = native ? -(solanaCredit(t, o.owner, null) + t.fee) : -solanaCredit(t, o.owner, route.inputToken.address);
  if (native ? debit < o.amount : debit !== o.amount) fail('UNIVERSAL_OWNER_DEBIT_MISMATCH');
  const locked = solanaCredit(t, o.state, o.mint);
  if (locked < o.amountInMin || (o.amountInMin === o.amount && locked !== o.amount)) fail('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
  return { status: 'FINALIZED', slot: t.slot, timestamp: t.blockTime, ownerDebit: native ? o.amount : debit, fee: t.fee, contentHash: t.contentHash };
}

// --- Settlement ---------------------------------------------------------------------------------------------------------------------------

export type MayanSwiftFulfilment = { readonly amount: bigint; readonly netAmount: bigint; readonly blockNumber: number; readonly blockHash: string; readonly timestamp: number;
  readonly contentHash: string };
/**
 * One destination transaction, proven: canonical and final (at or below the safe head), successful, exactly one `OrderFulfilled` from the pinned
 * Swift contract whose key is this order's hash, and the recipient's net credit of the output token (native: traced value movements) at or above
 * the minimum. Anything else is refused with a code; a transaction that fulfils another order is `MAYAN_SWIFT_NOT_THIS_ORDER`.
 */
export async function verifyMayanSwiftFulfilment(rpc: Rpc, route: UniversalRoute, hash: string): Promise<MayanSwiftFulfilment> {
  const o = mayanSwiftRouteOrder(route);
  return verifySwiftFulfilment(rpc, { chain: route.destinationChain, orderHash: o.orderHash, recipient: route.recipient,
    token: route.outputToken.kind === 'TOKEN' ? route.outputToken.address! : null, minimum: BigInt(route.minimumOutput) }, hash);
}
/** The fulfilment proof for explicit order terms (`verifyMayanSwiftFulfilment` derives them from the route). */
export async function verifySwiftFulfilment(rpc: Rpc, target: { readonly chain: string; readonly orderHash: string; readonly recipient: string; readonly token: string | null;
  readonly minimum: bigint }, hash: string): Promise<MayanSwiftFulfilment> {
  const d = mayanDestination(target.chain), o = { orderHash: target.orderHash };
  if (!/^0x[0-9a-f]{64}$/.test(hash)) fail('MAYAN_SWIFT_NOT_THIS_ORDER');
  if (quantity(await rpc('eth_chainId', [])) !== d.chainId) fail('UNIVERSAL_WRONG_CHAIN');
  const receipt = await evmCanonicalReceipt(rpc, hash);
  if (!receipt) fail('MAYAN_DESTINATION_NOT_FINAL');
  const blockNumber = Number(quantity(receipt!.blockNumber));
  if (blockNumber > await evmSafeHead(rpc)) fail('MAYAN_DESTINATION_NOT_FINAL');
  if (quantity(receipt!.status) !== 1n) fail('MAYAN_SWIFT_NOT_THIS_ORDER');
  const logs = (Array.isArray(receipt!.logs) ? receipt!.logs : []).filter(isObject);
  const fulfilled = logs.filter(l => String(l.address).toLowerCase() === MAYAN_SWIFT_EVM && Array.isArray(l.topics) && String(l.topics[0]).toLowerCase() === SWIFT_ORDER_FULFILLED);
  const ours = fulfilled.filter(l => typeof l.data === 'string' && /^0x[0-9a-fA-F]{192}$/.test(l.data) && '0x' + l.data.slice(2, 66).toLowerCase() === o.orderHash);
  if (ours.length !== 1) fail('MAYAN_SWIFT_NOT_THIS_ORDER');
  const netAmount = BigInt('0x' + String(ours[0]!.data).slice(130, 194));
  const recipient = target.recipient.toLowerCase();
  let amount = 0n;
  if (target.token !== null) {
    const token = target.token.toLowerCase();
    for (const l of logs) {
      if (String(l.address).toLowerCase() !== token || !Array.isArray(l.topics) || String(l.topics[0]).toLowerCase() !== ERC20_TRANSFER || l.topics.length !== 3) continue;
      const from = '0x' + String(l.topics[1]).slice(26).toLowerCase(), to = '0x' + String(l.topics[2]).slice(26).toLowerCase(), value = BigInt(String(l.data));
      if (to === recipient) amount += value;
      if (from === recipient) amount -= value;
    }
  } else {
    const tx = await rpc('eth_getTransactionByHash', [hash]);
    if (!isObject(tx) || hex(tx.hash) !== hash) fail('MAYAN_DESTINATION_NOT_FINAL');
    let movements: Awaited<ReturnType<typeof evmNativeMovements>>;
    try { movements = await evmNativeMovements(rpc, hash, tx as Record<string, unknown>, receipt!); }
    catch { return fail('UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE'); }
    for (const m of movements) {
      if (m.kind === 'suicide' && m.from === recipient && m.value !== '0') fail('UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE');
      if (m.to === recipient) amount += BigInt(m.value);
      if (m.from === recipient) amount -= BigInt(m.value);
    }
  }
  if (amount <= 0n) fail('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
  if (amount < target.minimum) fail('MAYAN_SWIFT_BELOW_MINIMUM');
  return { amount, netAmount, blockNumber, blockHash: hex(receipt!.blockHash), timestamp: receipt!.timestamp,
    contentHash: '0x' + sha256Hex(JSON.stringify({ receipt, orderHash: o.orderHash })) };
}

/**
 * A Solana refund, proven: finalized, successful, a top-level instruction of the pinned Swift V2 program over this order's state account, and the
 * owner credited in the locked token (native: lamports and any wrapped SOL), net of Mayan's fees.
 */
export async function verifyMayanSwiftRefund(solana: SolanaRpc, route: UniversalRoute, signature: string): Promise<{ amount: bigint; slot: number; contentHash: string } | null> {
  const o = mayanSwiftRouteOrder(route);
  return verifySwiftRefund(solana, { state: o.state, owner: o.owner, mint: o.mint, native: o.lockedNative }, signature);
}
/** The refund proof for explicit order terms (`verifyMayanSwiftRefund` derives them from the route). */
export async function verifySwiftRefund(solana: SolanaRpc, o: { readonly state: string; readonly owner: string; readonly mint: string; readonly native: boolean },
  signature: string): Promise<{ amount: bigint; slot: number; contentHash: string } | null> {
  const t = await solanaFinalizedTransaction(solana, signature);
  if (!t) return null;
  if (t.err !== null) fail('MAYAN_SWIFT_NOT_THIS_ORDER');
  if (!t.instructions.some(ix => ix.programId === MAYAN_SWIFT_V2_PROGRAM && ix.accounts.some(a => a.pubkey === o.state))) fail('MAYAN_SWIFT_NOT_THIS_ORDER');
  const amount = o.native ? solanaCredit(t, o.owner, null) + solanaCredit(t, o.owner, WRAPPED_SOL) : solanaCredit(t, o.owner, o.mint);
  if (amount <= 0n) fail('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
  return { amount, slot: t.slot, contentHash: t.contentHash };
}

export type MayanSwiftDeliveryResult = { delivery: DestinationDelivery; nonce: string } | { refund: RefundRecord; nonce: string } | { divergent: string } | { waiting: string };
/**
 * The delivery (or the refund) of this run's order. Candidates come only from Mayan's status (its fulfil and refund transactions); each is proven
 * on chain. `claim` reserves the order hash and the transaction for this run only (no duplicate settlement, no unrelated reconciliation).
 */
export async function findMayanSwiftDelivery(deps: { solana: SolanaRpc; destination: Rpc }, route: UniversalRoute, hint: ProviderStatusHint | null,
  claim: (nonce: string, hash: string) => Promise<boolean>): Promise<MayanSwiftDeliveryResult> {
  const orderHash = route.order.orderId;
  let waiting = 'UNIVERSAL_DESTINATION_PENDING';
  for (const hash of [...new Set(hint?.source === 'mayan.status' ? hint.destinationTxHashes : [])].filter(h => /^0x[0-9a-f]{64}$/.test(h)).slice(0, 8)) {
    let found: MayanSwiftFulfilment;
    try { found = await verifyMayanSwiftFulfilment(deps.destination, route, hash); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (/^(PUBLIC_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_)/.test(code)) throw cause;
      if (code === 'MAYAN_DESTINATION_NOT_FINAL') { waiting = 'UNIVERSAL_AWAITING_FINALITY'; continue; }
      if (code === 'MAYAN_SWIFT_NOT_THIS_ORDER') continue;
      if (code === 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE') { waiting = code; continue; }
      // The pinned contract fulfilled exactly this order but the recipient's credit does not meet the reviewed terms: a divergence.
      if (code === 'MAYAN_SWIFT_BELOW_MINIMUM') return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
      if (code === 'MAYAN_SWIFT_RECIPIENT_NOT_CREDITED') return { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
      throw cause;
    }
    if (!await claim(orderHash, hash)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    return { nonce: orderHash, delivery: { chainId: route.destinationChain, transactionHash: hash, position: { kind: 'BLOCK', height: found.blockNumber },
      blockHash: found.blockHash, timestamp: found.timestamp, recipient: route.recipient, token: route.outputToken.kind === 'NATIVE' ? 'native' : route.outputToken.address!,
      amount: found.amount.toString(), orderBound: true, orderProof: MAYAN_SWIFT_PROOF, discoveredBy: 'PROVIDER_HINT', contentHash: found.contentHash, final: true } };
  }
  for (const signature of [...new Set(hint?.source === 'mayan.status' ? hint.refundTxHashes : [])].filter(s => !s.startsWith('0x')).slice(0, 4)) {
    let refunded: Awaited<ReturnType<typeof verifyMayanSwiftRefund>>;
    try { refunded = await verifyMayanSwiftRefund(deps.solana, route, signature); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (/^(SOLANA_RPC_|UNIVERSAL_RPC_)/.test(code)) throw cause;
      continue;
    }
    if (!refunded) { waiting = 'UNIVERSAL_AWAITING_SOURCE_FINALITY'; continue; }
    if (!await claim(orderHash, signature)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    const refund = route.order.refunds[0]!;
    return { nonce: orderHash, refund: { chainId: SOLANA_MAINNET, transactionHash: signature, recipient: route.depositor, token: refund.currency, amount: refunded.amount.toString() } };
  }
  return { waiting };
}

// --- Admission ----------------------------------------------------------------------------------------------------------------------------

const requireProof = (ok: boolean) => { if (!ok) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); };
/** The Swift V2 program, the CPI proxy and the fee manager (loader state, upgrade authority, code hash) and the destination's Swift contract code. */
export async function assertMayanSwiftAdmission(solana: SolanaRpc, destination: Rpc, destinationChain: string): Promise<void> {
  try {
    const pin = MAYAN_SWIFT_EVM_CODE_SHA256[destinationChain];
    requireProof(Boolean(pin) && quantity(await destination('eth_chainId', [])) === mayanDestination(destinationChain).chainId);
    const [slot, block] = await Promise.all([solana('getSlot', [{ commitment: 'finalized' }]), destination('eth_blockNumber', [])]);
    if (!Number.isSafeInteger(slot) || typeof block !== 'string') fail('UNIVERSAL_RPC_INVALID');
    requireProof(await evmCodeSha256(destination, MAYAN_SWIFT_EVM, tag(quantity(block))) === pin);
    requireProof(await solana('getGenesisHash', []) === UNIVERSAL_ROUTER_DEPLOYMENT.solana.genesisHash && SWIFT_PROGRAMS.every(([, , deployed]) => (slot as number) > deployed));
    const keys = SWIFT_PROGRAMS.flatMap(([id, data]) => [id, data]);
    const result = await solana('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'finalized', minContextSlot: slot }]);
    requireProof(isObject(result) && Array.isArray(result.value) && result.value.length === keys.length);
    const read = (index: number, executable: boolean) => {
      const a: unknown = (result as { value: unknown[] }).value[index];
      requireProof(isObject(a) && a.owner === 'BPFLoaderUpgradeab1e11111111111111111111111' && a.executable === executable && Array.isArray(a.data) && a.data[1] === 'base64');
      return Buffer.from(fromBase64((a as { data: unknown[] }).data[0], 16_000_000));
    };
    SWIFT_PROGRAMS.forEach(([, account, deployed, authority, hash], i) => {
      const p = read(2 * i, true), data = read(2 * i + 1, false);
      requireProof(p.length === 36 && p.readUInt32LE() === 2 && base58Encode(p.subarray(4)) === account && data.length > 45 && data.readUInt32LE() === 3 &&
        data.readBigUInt64LE(4) === BigInt(deployed) && (authority === null ? data[12] === 0 : data[12] === 1 && base58Encode(data.subarray(13, 45)) === authority) &&
        sha256Hex(data.subarray(45)) === hash);
    });
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    // A read that failed is unavailability; anything the pins refused is an unexpected contract.
    if (/^(PUBLIC_RPC_|SOLANA_RPC_|UNIVERSAL_RPC_)/.test(code)) throw cause;
    fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  }
}
/** Mayan's fees a Swift order signs: a re-quote may never raise them (an order could then go unfulfilled or refund less). */
export const mayanSwiftFees = (route: UniversalRoute) => { const o = mayanSwiftRouteOrder(route); return { cancelFee: o.cancelFee, refundFee: o.refundFee }; };
export const isMayanSwift = (route: UniversalRoute) => route.order.kind === MAYAN_SWIFT_KIND;
export { ZERO_EVM as MAYAN_ZERO_ADDRESS };
