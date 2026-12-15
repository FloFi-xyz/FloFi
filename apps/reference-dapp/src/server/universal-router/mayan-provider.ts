// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MAYAN-INTEGRATION-001: Mayan as an executable routing provider of the universal router, beside Relay.
 *
 * FAST_MCTP bridges and auction orders use the official quote API. The bridge floor includes the Circle cap, redeem fee and maximum
 * protocol fee. An auction enforces the signed output minimum and deadline. EVM inputs may be swapped into USDC by the Forwarder.
 * Solana sources spend native USDC and require standard finality. BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: Swift V2 orders from Solana execute for any
 * SPL (classic token program) or native input (`mayan-swift.ts`). Mayan's API offers no MCTP or Wormhole Swap quote for these networks (recorded
 * sweep, testdata/universal/mayan-mode-matrix-2026-12-15.json): those modes are never advertised as executable.
 * Server-side and read-only: nothing here can sign or send. The message account key is created only while the Review is compiled.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { canonicalizeUniversalRoute, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { publicKeyBytes } from '@defi-workflow-engine/reference-compiler';
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { providerHttpError, providerRefusalCode, type UniversalHttp, type UniversalHttpOptions } from './http.ts';
import type { ProviderStatus, ProviderStatusHint, UniversalQuoteRequest } from './relay-provider.ts';
import { MAYAN_CCTP, MAYAN_EVM_FAST_MCTP, MAYAN_FAST_MCTP_PROGRAM, MAYAN_SOURCE_USDC, mayanDestinationOfMayanChain, mayanDirectFloor, mayanInitBridgeLedger } from './mayan-cctp.ts';
import { MAYAN_FORWARDER, MAYAN_SOLANA_MINT_RECIPIENT, mayanEvmDepositData, mayanEvmDepositValue, mayanEvmOrderId, mayanOrderMinimum, type MayanEvmIntent } from './mayan-evm.ts';
import { SOLANA_MAINNET, isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_TOKEN_PROGRAM_ID } from '@defi-workflow-engine/reference-compiler';
import { createMayanSwiftBuilder, MAYAN_CPI_PROXY, MAYAN_SWIFT_EVM, MAYAN_SWIFT_KIND, MAYAN_SWIFT_PROTOCOL, MAYAN_SWIFT_V2_PROGRAM, MAYAN_ZERO_ADDRESS, mayanSwiftAccounts, mayanSwiftInitInstruction,
  mayanSwiftWormholeChain, type MayanSwiftBuilder, type MayanSwiftOrder } from './mayan-swift.ts';

export const MAYAN_PROTOCOL = 'mayan-fast-mctp';
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const fail = (code: string): never => { throw new Error(code); };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const rawHash = (raw: unknown) => '0x' + createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export type MayanProviderAdapter = {
  readonly id: 'mayan';
  /** Reject incompatible requests before querying Mayan. */
  readonly executes: (request: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'>) => boolean;
  /** `mode`: the reviewed route's own mode on a re-quote (a boolean is the FAST_MCTP auction flag, as before). */
  readonly quote: (request: UniversalQuoteRequest, options?: UniversalHttpOptions, mode?: boolean | MayanMode) => Promise<UniversalRoute>;
  readonly candidates: (request: UniversalQuoteRequest) => Promise<UniversalRoute[]>;
  /** Mayan's swap status by source signature: a hint naming candidate destination transactions, never settlement proof. */
  readonly status: (sourceSignature: string) => Promise<ProviderStatusHint>;
  readonly circleIris: string;
  /** Read-only transport for Circle's Iris attestation API (the same bounded client as the quotes). */
  readonly circle: Pick<UniversalHttp, 'get'>;
  /** BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: builds a Swift order's Solana instructions (a swap from Mayan's API through the same bounded client). */
  readonly swiftBuilder: MayanSwiftBuilder;
};

/** The quote request Mayan's official SDK sends (fetchQuote), with the SDK version its API expects. */
export function mayanQuoteParams(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount' | 'slippageBps'>, sdkVersion: string) {
  // Mayan encodes every native coin (SOL included) as the zero address.
  const token = (t: UniversalQuoteRequest['inputToken']) => t.kind === 'NATIVE' ? '0x0000000000000000000000000000000000000000' : t.address!;
  return new URLSearchParams({ amountIn64: r.amount, fromToken: token(r.inputToken), fromChain: r.source.providers.mayan ?? '', toToken: token(r.outputToken),
    toChain: r.destination.providers.mayan ?? '', slippageBps: String(r.slippageBps), gasDrop: '0', swift: 'true', mctp: 'true', fastMctp: 'true', wormhole: 'true',
    gasless: 'false', onlyDirect: 'false', fullList: 'true', sdkVersion });
}

export type MayanMode = 'FAST_MCTP_BRIDGE' | 'FAST_MCTP_ORDER' | 'SWIFT';
export function mayanExecutesPair(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'> & Partial<Pick<UniversalQuoteRequest, 'inputTokenProgram'>>): boolean {
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan), source = mayanDestinationOfMayanChain(r.source.providers.mayan);
  // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: from Base, Arbitrum One or Ethereum, any asset Mayan quotes to any asset on another of them or on Solana
  // (FAST_MCTP bridge or auction order, with a source swap into USDC when needed); the quote decides the mode (isMayanEvmQuote).
  if (source !== null && source.chain === r.source.chain)
    return r.destination.chain === SOLANA_MAINNET ? r.destination.providers.mayan === 'solana' : destination !== null && destination.chain === r.destination.chain && destination.chain !== source.chain;
  // From Solana USDC: the direct bridge (USDC out) or an auction order (any output Mayan quotes) to Base, Arbitrum One or Ethereum.
  if (r.source.providers.mayan === 'solana' && r.inputToken.address === MAYAN_SOURCE_USDC && destination !== null && destination.chain === r.destination.chain &&
    r.inputToken.kind === 'TOKEN' && r.inputToken.decimals === 6) return true;
  return mayanSwiftPair(r);
}
/** BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: a Swift V2 order from any native or classic-SPL Solana input (never a Token-2022 mint) to Base, Arbitrum One or Ethereum. */
export function mayanSwiftPair(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken'> & Partial<Pick<UniversalQuoteRequest, 'inputTokenProgram'>>): boolean {
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan);
  return r.source.chain === SOLANA_MAINNET && r.source.providers.mayan === 'solana' && destination !== null && destination.chain === r.destination.chain &&
    (r.inputToken.kind === 'NATIVE' || r.inputToken.kind === 'TOKEN' && r.inputTokenProgram === SOLANA_TOKEN_PROGRAM_ID && isSolanaPublicKey(r.inputToken.address ?? ''));
}

/** Whether one Mayan quote is the executable direct FAST_MCTP bridge for this request (field by field, nothing inferred). */
export function isMayanDirectQuote(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount'>): boolean {
  const from = isObject(q.fromToken) ? q.fromToken : {}, to = isObject(q.toToken) ? q.toToken : {};
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan);
  if (mayanExecutesPair(r) && r.source.ecosystem === 'EVM') return isMayanEvmQuote(q, r);
  if (r.source.ecosystem === 'SOLANA' && r.inputToken.address !== MAYAN_SOURCE_USDC) return false;
  if (mayanExecutesPair(r) && destination !== null && q.hasAuction === true) return q.type === 'FAST_MCTP' && (q.referrerBps ?? 0) === 0 && q.fromChain === 'solana' &&
    q.toChain === destination.mayanChain && from.contract === MAYAN_SOURCE_USDC && from.decimals === 6 && lower(to.contract) === mayanToken(r.outputToken, false) &&
    to.decimals === r.outputToken.decimals && q.effectiveAmountIn64 === r.amount && q.fastMctpInputContract === MAYAN_SOURCE_USDC && (q.gasDrop ?? 0) === 0 && !q.relayer &&
    q.circleMaxFee64 === MAYAN_CCTP.circleMaxFee.toString() && q.fastMctpMinFinality === MAYAN_CCTP.minFinalityThreshold && typeof q.redeemRelayerFee64 === 'string' &&
    UNITS.test(q.redeemRelayerFee64) && typeof q.refundRelayerFee64 === 'string' && UNITS.test(q.refundRelayerFee64) && typeof q.deadline64 === 'string' &&
    /^[1-9][0-9]{0,19}$/.test(q.deadline64) && q.minAmountOut !== undefined && typeof q.expectedAmountOutBaseUnits === 'string' && UNITS.test(q.expectedAmountOutBaseUnits) &&
    (q.solanaRelayerFee64 === undefined || q.solanaRelayerFee64 === '0');
  return mayanExecutesPair(r) && destination !== null && q.type === 'FAST_MCTP' && q.hasAuction === false && r.outputToken.kind === 'TOKEN' && r.outputToken.decimals === 6 &&
    lower(r.outputToken.address) === destination.usdc && q.onlyBridging === true && (q.referrerBps ?? 0) === 0 &&
    q.fromChain === 'solana' && q.toChain === destination.mayanChain && from.contract === MAYAN_SOURCE_USDC && typeof to.contract === 'string' &&
    to.contract.toLowerCase() === destination.usdc && from.decimals === 6 && to.decimals === 6 && q.effectiveAmountIn64 === r.amount &&
    (q.fastMctpInputContract === undefined || q.fastMctpInputContract === MAYAN_SOURCE_USDC) && (q.gasDrop ?? 0) === 0 && !q.relayer &&
    q.circleMaxFee64 === MAYAN_CCTP.circleMaxFee.toString() && q.fastMctpMinFinality === MAYAN_CCTP.minFinalityThreshold &&
    typeof q.redeemRelayerFee64 === 'string' && UNITS.test(q.redeemRelayerFee64) && typeof q.expectedAmountOutBaseUnits === 'string' &&
    UNITS.test(q.expectedAmountOutBaseUnits) && (q.solanaRelayerFee64 === undefined || q.solanaRelayerFee64 === '0');
}

/** The SDK's `getAmountOfFractionalAmount`: a decimal amount of Mayan's API, cut to at most 8 decimals (JavaScript number formatting, as the SDK does). */
export function mayanFractional(amount: unknown, decimals: number): bigint {
  if ((typeof amount !== 'string' && typeof amount !== 'number') || amount === '' || !Number.isFinite(Number(amount)) || Number(amount) < 0) return fail('MAYAN_QUOTE_INCONSISTENT');
  const cut = Math.min(8, decimals), fixed = Number(amount).toFixed(cut + 1).match(new RegExp(`^\\d+(?:\\.\\d{0,${cut}})?`))?.[0] ?? fail('MAYAN_QUOTE_INCONSISTENT');
  const [whole, fraction = ''] = fixed.split('.');
  return BigInt(whole! + fraction.padEnd(decimals, '0').slice(0, decimals));
}
const lower = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : null;
/** A token of a request as Mayan names it: the zero address for a native coin, else its contract (lower-case on EVM) or mint. */
const mayanToken = (t: UniversalQuoteRequest['inputToken'], solana: boolean) => t.kind === 'NATIVE' ? '0x0000000000000000000000000000000000000000' : solana ? t.address! : t.address!.toLowerCase();
/**
 * An EVM-source FAST_MCTP quote, field by field (BUILD-FLOFI-MULTICHAIN-COVERAGE-001): the request's own input and output tokens and amount, Mayan
 * FastMCTP with the source chain's USDC as its input, no gas drop, referrer or relayer. A bridge (no auction) delivers the destination's USDC; an
 * order (auction) names its deadline; a non-USDC input carries the swap's minimum middle amount.
 */
function isMayanEvmQuote(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount'>): boolean {
  const from = isObject(q.fromToken) ? q.fromToken : {}, to = isObject(q.toToken) ? q.toToken : {};
  const source = mayanDestinationOfMayanChain(r.source.providers.mayan), solanaOut = r.destination.chain === SOLANA_MAINNET;
  const destination = solanaOut ? null : mayanDestinationOfMayanChain(r.destination.providers.mayan);
  if (!source || (!solanaOut && !destination)) return false;
  const usdcOut = solanaOut ? MAYAN_SOURCE_USDC : destination!.usdc, swap = lower(from.contract) !== source.usdc;
  const toContract = solanaOut ? (typeof to.contract === 'string' ? to.contract : null) : lower(to.contract);
  return q.type === 'FAST_MCTP' && typeof q.hasAuction === 'boolean' && (q.referrerBps ?? 0) === 0 && q.fromChain === source.mayanChain &&
    q.toChain === (solanaOut ? 'solana' : destination!.mayanChain) && lower(from.contract) === mayanToken(r.inputToken, false) &&
    toContract === mayanToken(r.outputToken, solanaOut) && from.decimals === r.inputToken.decimals && to.decimals === r.outputToken.decimals &&
    q.effectiveAmountIn64 === r.amount && lower(q.fastMctpInputContract) === source.usdc && lower(q.fastMctpMayanContract) === MAYAN_EVM_FAST_MCTP &&
    (q.gasDrop ?? 0) === 0 && !q.relayer && typeof q.circleMaxFee64 === 'string' && UNITS.test(q.circleMaxFee64) && Number.isInteger(q.fastMctpMinFinality) &&
    (q.fastMctpMinFinality as number) >= 1 && (q.fastMctpMinFinality as number) <= 2000 && typeof q.redeemRelayerFee64 === 'string' && UNITS.test(q.redeemRelayerFee64) &&
    typeof q.expectedAmountOutBaseUnits === 'string' && UNITS.test(q.expectedAmountOutBaseUnits) && (q.solanaRelayerFee64 === undefined || q.solanaRelayerFee64 === '0') &&
    (!swap || q.minMiddleAmount !== undefined && q.minMiddleAmount !== null) &&
    (q.hasAuction ? typeof q.deadline64 === 'string' && /^[1-9][0-9]{0,19}$/.test(q.deadline64) && typeof q.refundRelayerFee64 === 'string' && UNITS.test(q.refundRelayerFee64) &&
      q.minAmountOut !== undefined : lower(toContract) === lower(usdcOut));
}
/**
 * The owner's slippage bound on a Mayan minimum: `expected × (1 − slippage)`, cut to the order's on-chain precision (Mayan carries order amounts with
 * at most 8 decimals, so an 18-decimal minimum is the bound truncated to 8 decimals, never a looser one).
 */
export function mayanSlippageBound(expected: bigint, slippageBps: number, order: boolean, decimals: number): bigint {
  const bound = expected * BigInt(10_000 - slippageBps) / 10_000n, step = order && decimals > 8 ? 10n ** BigInt(decimals - 8) : 1n;
  return bound - bound % step;
}
export type MayanEvmTerms = { readonly redeemFee: bigint; readonly circleMaxFee: bigint; readonly minFinality: number; readonly expected: bigint; readonly minimum: bigint;
  readonly protocolFeeEstimate: bigint; readonly middleMin: bigint | null; readonly order: MayanEvmIntent['order'] | null };
/** The provable terms of an EVM-source quote: the order's on-chain minimum (auction) or FastMCTP's own floor on what is burned (bridge). */
export function mayanEvmTerms(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'amount' | 'destination' | 'outputToken' | 'nowMs'>): MayanEvmTerms {
  const input = BigInt(r.amount), redeem = BigInt(q.redeemRelayerFee64 as string), circle = BigInt(q.circleMaxFee64 as string);
  // Mayan names a middle amount on every quote; only an input that is not the source USDC is swapped (the SDK's `fromToken !== fastMctpInputContract`).
  const swapped = lower((q.fromToken as Record<string, unknown> | undefined)?.contract) !== lower(q.fastMctpInputContract);
  const middleMin = swapped ? mayanFractional(q.minMiddleAmount, 6) : null;
  const bridged = middleMin ?? input, expected = BigInt(q.expectedAmountOutBaseUnits as string);
  if (redeem + circle >= bridged) fail('MAYAN_AMOUNT_TOO_LOW');
  const base = { redeemFee: redeem, circleMaxFee: circle, minFinality: q.fastMctpMinFinality as number, expected, middleMin };
  if (q.hasAuction) {
    const deadline = BigInt(q.deadline64 as string), refundFee = BigInt(q.refundRelayerFee64 as string);
    if (!Number.isFinite(new Date(Number(deadline) * 1000).getTime()) || Number(deadline) * 1000 <= r.nowMs) fail('MAYAN_ORDER_DEADLINE_INVALID');
    if (refundFee + circle >= bridged) fail('MAYAN_AMOUNT_TOO_LOW');
    const decimals = r.outputToken.decimals, amountOutMin = mayanFractional(q.minAmountOut, Math.min(8, decimals));
    const tokenOut = r.outputToken.kind === 'NATIVE' ? '0'.repeat(64) : r.destination.chain === SOLANA_MAINNET
      ? Buffer.from(publicKeyBytes(r.outputToken.address!)).toString('hex') : r.outputToken.address!.toLowerCase().slice(2).padStart(64, '0');
    const minimum = mayanOrderMinimum(amountOutMin, decimals);
    if (amountOutMin <= 0n || minimum > expected) fail('MAYAN_QUOTE_INCONSISTENT');
    return { ...base, minimum, protocolFeeEstimate: 0n, order: { tokenOut, amountOutMin, refundFee, deadline } };
  }
  const floor = mayanDirectFloor(bridged, circle, redeem);
  if (expected < floor || (middleMin === null && expected > input - redeem)) fail('MAYAN_QUOTE_INCONSISTENT');
  const protocol = bridged - redeem - circle - expected;
  return { ...base, minimum: floor, protocolFeeEstimate: protocol > 0n ? protocol : 0n, order: null };
}

/**
 * The provable terms of a direct quote: FloFi's floor, Mayan's expected output (never above the net input), the fee lines. `circleMaxFee`: Circle's
 * fee cap (zero for the Solana source's standard finality; Mayan's quoted cap for an EVM source's fast finality), part of the floor.
 */
export function mayanDirectTerms(q: Record<string, unknown>, amount: string) {
  const input = BigInt(amount), redeem = BigInt(q.redeemRelayerFee64 as string);
  const circle = typeof q.circleMaxFee64 === 'string' && UNITS.test(q.circleMaxFee64) ? BigInt(q.circleMaxFee64) : MAYAN_CCTP.circleMaxFee;
  if (redeem + circle >= input) fail('MAYAN_AMOUNT_TOO_LOW');
  const net = input - redeem, floor = mayanDirectFloor(input, circle, redeem);
  const quoted = BigInt(q.expectedAmountOutBaseUnits as string);
  // Mayan's expectation must lie between the contract floor and the net of the redeem fee; a quote outside cannot be FAST_MCTP direct.
  if (quoted > net || quoted < floor) fail('MAYAN_QUOTE_INCONSISTENT');
  const protocol = net - circle - quoted;
  return { redeemFee: redeem, circleMaxFee: circle, expected: quoted, minimum: floor, protocolFeeEstimate: protocol > 0n ? protocol : 0n };
}

/**
 * A verified Solana-source FAST_MCTP quote (the direct bridge or an auction order) as a canonical universal route; `randomKey` is the ledger seed
 * (fresh for every quote).
 */
export function normalizeMayanQuote(raw: unknown, r: UniversalQuoteRequest, randomKey: number, auction?: boolean): UniversalRoute {
  const refused = providerHttpError(raw);
  if (refused) fail(/SDK_VERSION/i.test(refused.message) ? 'MAYAN_API_VERSION_REJECTED_UNAVAILABLE' : providerRefusalCode('MAYAN', refused));
  if (!mayanExecutesPair(r)) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
  if (!isObject(raw) || !Array.isArray(raw.quotes)) fail('MAYAN_RESPONSE_INVALID');
  if (r.source.ecosystem === 'EVM') fail('MAYAN_ROUTE_NOT_EXECUTABLE'); // EVM sources: normalizeMayanEvmQuote
  const eligible = (raw as { quotes: unknown[] }).quotes.filter(isObject).filter(q => (auction === undefined || q.hasAuction === auction) && isMayanDirectQuote(q, r));
  const bridges = eligible.filter(q => q.hasAuction === false);
  if (bridges.length > 1) fail('MAYAN_QUOTE_AMBIGUOUS');
  if (!eligible.length) fail('MAYAN_NO_ROUTE');
  // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the direct bridge and the auction order are compared on their provable minimum (the order's on-chain minimum,
  // the bridge's floor) under the owner's slippage bound; the highest wins (ties: the bridge). Mayan's mode is never a choice the owner makes.
  let refusal = 'MAYAN_NO_ROUTE';
  const judged = eligible.flatMap(q => {
    try {
      const t = q.hasAuction ? mayanEvmTerms(q, r) : { ...mayanDirectTerms(q, r.amount), order: null };
      if (t.minimum < mayanSlippageBound(t.expected, r.slippageBps, t.order !== null, r.outputToken.decimals)) { refusal = 'MAYAN_MINIMUM_BELOW_SLIPPAGE'; return []; }
      return [{ q, terms: t }];
    } catch (cause) { refusal = cause instanceof Error ? cause.message : refusal; return []; }
  }).sort((a, b) => a.terms.minimum !== b.terms.minimum ? (b.terms.minimum > a.terms.minimum ? 1 : -1) : (a.terms.order ? 1 : 0) - (b.terms.order ? 1 : 0));
  const { q, terms } = judged[0] ?? fail(refusal), order = terms.order ?? undefined;
  const recipient = r.recipient.toLowerCase(), destination = mayanDestinationOfMayanChain(r.destination.providers.mayan)!;
  const init = mayanInitBridgeLedger({ owner: r.owner, recipient, randomKey, amount: BigInt(r.amount), minimum: terms.minimum, redeemFee: terms.redeemFee,
    maxFee: MAYAN_CCTP.circleMaxFee, destination: destination.chain, ...order ? { order } : {} });
  const outToken = r.outputToken.kind === 'NATIVE' ? { ...r.outputToken } : { ...r.outputToken, address: r.outputToken.address!.toLowerCase() };
  const expiresMs = Math.min(r.nowMs + r.reviewTtlSeconds * 1000, order ? Number(order.deadline) * 1000 : Infinity);
  const eta = typeof q.etaSeconds === 'number' && Number.isFinite(q.etaSeconds) ? Math.max(0, Math.min(86_400, Math.round(q.etaSeconds))) : 0;
  const hash = rawHash(raw), USDC = destination.usdc, base = r.destination.chain;
  return canonicalizeUniversalRoute({ format: 'flofi.universal-route.v1', provider: 'mayan', protocol: MAYAN_PROTOCOL, sourceChain: r.source.chain, destinationChain: base,
    inputToken: { ...r.inputToken, symbol: 'USDC' }, outputToken: order ? outToken : { ...r.outputToken, address: USDC, symbol: 'USDC' }, inputAmount: r.amount,
    expectedOutput: terms.expected.toString(), minimumOutput: terms.minimum.toString(), slippageBps: r.slippageBps, depositor: r.owner, recipient, refundAddress: r.owner,
    steps: [{ kind: 'BRIDGE', protocol: MAYAN_PROTOCOL, fromChain: r.source.chain, toChain: base, fromToken: MAYAN_SOURCE_USDC,
      toToken: order ? outToken.address ?? 'native' : USDC, amountIn: r.amount, amountOut: terms.expected.toString() }],
    fees: [
      ...terms.redeemFee > 0n ? [{ kind: 'RELAYER_DESTINATION_GAS' as const, label: 'Mayan redeem relayer fee', chainId: base, token: USDC, decimals: 6, symbol: 'USDC',
        amount: terms.redeemFee.toString(), included: true, recipient: null }] : [],
      ...terms.protocolFeeEstimate > 0n ? [{ kind: 'BRIDGE_OTHER' as const, label: 'Mayan protocol fee (estimate, at most 1%)', chainId: base, token: USDC, decimals: 6,
        symbol: 'USDC', amount: terms.protocolFeeEstimate.toString(), included: true, recipient: null }] : []],
    source: { ecosystem: 'SOLANA', chainId: r.source.chain, instruction: { programId: init.programId, accounts: init.accounts, data: '0x' + init.data.toString('hex') } },
    order: { kind: 'MAYAN_FAST_MCTP_V1', orderId: '0x' + Buffer.from(publicKeyBytes(init.ledger)).toString('hex'),
      orderData: { mode: order ? 'FAST_MCTP_ORDER' : 'FAST_MCTP_BRIDGE', ledger: init.ledger, ledgerSeed: randomKey, redeemFee: terms.redeemFee.toString(),
        circleMaxFee: MAYAN_CCTP.circleMaxFee.toString(), minFinalityThreshold: MAYAN_CCTP.minFinalityThreshold, sourceDomain: MAYAN_CCTP.sourceDomain,
        destinationDomain: destination.domain, mintRecipient: MAYAN_EVM_FAST_MCTP,
        ...order ? { order: { tokenOut: order.tokenOut, amountOutMin: order.amountOutMin.toString(), refundFee: order.refundFee.toString(), deadline: order.deadline.toString() } } : {} },
      solver: MAYAN_EVM_FAST_MCTP, deadline: order ? Number(order.deadline) : Math.floor(expiresMs / 1000) + 600, depository: MAYAN_FAST_MCTP_PROGRAM,
      // An order its auction does not fulfil before its deadline is refunded to the recipient in the destination's USDC (minus Mayan's refund fee).
      refunds: order ? [{ chainId: base, recipient, currency: USDC }] : [] },
    destination: { additionalAuthorization: 'NONE' },
    quote: { id: typeof q.quoteId === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(q.quoteId) ? q.quoteId : 'mayan-' + hash.slice(2, 34), rawHash: hash, quotedAt: iso(r.nowMs),
      expiresAt: iso(expiresMs), estimatedDurationSeconds: eta } });
}

/**
 * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 (P02): a Swift V2 quote from Solana, field by field — the request's own input, output and amount, the classic
 * SPL program for the locked token, no gas drop, referrer, relayer (the owner is its own relayer) or custom payload, a future deadline, and the
 * relayer fees the order signs. A different locked token means an SDK swap on Solana, bounded by its minimum middle amount.
 */
export function isMayanSwiftQuote(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount' | 'nowMs'> &
  Partial<Pick<UniversalQuoteRequest, 'inputTokenProgram'>>): boolean {
  const from = isObject(q.fromToken) ? q.fromToken : {}, to = isObject(q.toToken) ? q.toToken : {};
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan);
  if (!mayanSwiftPair(r) || !destination) return false;
  const input = r.inputToken.kind === 'NATIVE' ? MAYAN_ZERO_ADDRESS : r.inputToken.address;
  const locked = q.swiftInputContract;
  const swap = from.contract !== locked;
  let wormhole: number;
  try { wormhole = mayanSwiftWormholeChain(destination.chain); } catch { return false; }
  return q.type === 'SWIFT' && q.swiftVersion === 'V2' && q.gasless === false && !q.relayer && (q.referrerBps ?? 0) === 0 && (q.gasDrop ?? 0) === 0 && q.fromChain === 'solana' &&
    q.toChain === destination.mayanChain && from.contract === input && from.decimals === r.inputToken.decimals && lower(to.contract) === mayanToken(r.outputToken, false) &&
    (r.inputToken.kind === 'NATIVE' || from.standard === undefined || from.standard === 'spl') &&
    to.decimals === r.outputToken.decimals && to.wChainId === wormhole && q.effectiveAmountIn64 === r.amount && q.swiftInputContractStandard === 'spl' &&
    typeof locked === 'string' && (locked === MAYAN_ZERO_ADDRESS || isSolanaPublicKey(locked)) && Number.isSafeInteger(q.swiftInputDecimals) &&
    (q.swiftInputDecimals as number) >= 0 && (q.swiftInputDecimals as number) <= 18 && (!swap || q.minMiddleAmount !== undefined && q.minMiddleAmount !== null) &&
    typeof q.cancelRelayerFee64 === 'string' && UNITS.test(q.cancelRelayerFee64) && typeof q.refundRelayerFee64 === 'string' && UNITS.test(q.refundRelayerFee64) &&
    (q.submitRelayerFee64 === '0' || q.submitRelayerFee64 === 0) && typeof q.deadline64 === 'string' && /^[1-9][0-9]{0,19}$/.test(q.deadline64) &&
    Number(q.deadline64) * 1000 > r.nowMs && Number.isInteger(q.swiftAuctionMode) && (q.swiftAuctionMode as number) >= 0 && (q.swiftAuctionMode as number) <= 255 &&
    Number.isInteger(q.protocolBps ?? 0) && (q.protocolBps as number ?? 0) >= 0 && (q.protocolBps as number ?? 0) <= 255 && q.minAmountOut !== undefined &&
    typeof q.expectedAmountOutBaseUnits === 'string' && UNITS.test(q.expectedAmountOutBaseUnits) && typeof q.quoteId === 'string' && /^(0x)?[0-9a-fA-F]{2,32}$/.test(q.quoteId) &&
    q.quoteId.replace(/^0x/, '').length % 2 === 0 && q.customPayload === undefined;
}
/** A Swift quote's provable terms: the order's on-chain minimum (8-decimal precision) and what it locks (BUILD-FLOFI-MULTICHAIN-AUTOMATION-001). */
export function mayanSwiftTerms(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'amount' | 'outputToken'>) {
  const decimals = r.outputToken.decimals, fromToken = q.fromToken as Record<string, unknown>;
  const amountInMin = fromToken.contract === q.swiftInputContract ? BigInt(r.amount) : mayanFractional(q.minMiddleAmount, q.swiftInputDecimals as number);
  const amountOutMin = mayanFractional(q.minAmountOut, Math.min(8, decimals)), minimum = mayanOrderMinimum(amountOutMin, decimals);
  const expected = BigInt(q.expectedAmountOutBaseUnits as string), cancelFee = BigInt(q.cancelRelayerFee64 as string), refundFee = BigInt(q.refundRelayerFee64 as string);
  if (amountOutMin <= 0n || minimum > expected || amountInMin <= cancelFee + refundFee) fail('MAYAN_QUOTE_INCONSISTENT');
  return { amountInMin, amountOutMin, minimum, expected, cancelFee, refundFee, deadline: BigInt(q.deadline64 as string) };
}
/** The quote fields the official SDK reads to build a Swift order from Solana (`createSwiftFromSolanaInstructions`, its swap and its order hash). */
const SWIFT_QUOTE_FIELDS = ['type', 'swiftVersion', 'fromChain', 'toChain', 'swiftInputContract', 'swiftInputContractStandard', 'swiftInputDecimals', 'effectiveAmountIn64',
  'minMiddleAmount', 'minAmountOut', 'gasDrop', 'cancelRelayerFee64', 'refundRelayerFee64', 'submitRelayerFee64', 'deadline64', 'referrerBps', 'protocolBps',
  'swiftAuctionMode', 'quoteId', 'suggestedPriorityFee', 'slippageBps', 'gasless', 'relayer', 'maxSwapAccounts', 'maxSwapDataLength'] as const;
/**
 * The executable Swift route of a request. The order is FloFi's: its random key is the quote id and 16 bytes of FloFi entropy (the SDK's memo),
 * so the order hash, its state account and the committed `init_order` are fixed here and re-derived at every later step.
 */
export function normalizeMayanSwiftQuote(raw: unknown, r: UniversalQuoteRequest, entropy: Uint8Array = randomBytes(16)): UniversalRoute {
  const refused = providerHttpError(raw);
  if (refused) fail(/SDK_VERSION/i.test(refused.message) ? 'MAYAN_API_VERSION_REJECTED_UNAVAILABLE' : providerRefusalCode('MAYAN', refused));
  if (!mayanSwiftPair(r)) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
  if (!isObject(raw) || !Array.isArray(raw.quotes)) fail('MAYAN_RESPONSE_INVALID');
  if (entropy.length !== 16) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
  const eligible = (raw as { quotes: unknown[] }).quotes.filter(isObject).filter(q => isMayanSwiftQuote(q, r));
  if (!eligible.length) fail('MAYAN_NO_ROUTE');
  let refusal = 'MAYAN_NO_ROUTE';
  const decimals = r.outputToken.decimals;
  const judged = eligible.flatMap(q => {
    try {
      const locked = q.swiftInputContract as string, lockedDecimals = q.swiftInputDecimals as number;
      const { amountInMin, amountOutMin, minimum, expected, cancelFee, refundFee } = mayanSwiftTerms(q, r);
      if (minimum < mayanSlippageBound(expected, r.slippageBps, true, decimals)) { refusal = 'MAYAN_MINIMUM_BELOW_SLIPPAGE'; return []; }
      return [{ q, locked, lockedDecimals, amountInMin, amountOutMin, minimum, expected, cancelFee, refundFee }];
    } catch (cause) { refusal = cause instanceof Error ? cause.message : refusal; return []; }
  }).sort((a, b) => a.minimum === b.minimum ? 0 : b.minimum > a.minimum ? 1 : -1);
  const best = judged[0] ?? fail(refusal), q = best.q;
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan)!, lockedNative = best.locked === MAYAN_ZERO_ADDRESS;
  const memoHex = Buffer.from(entropy).toString('hex'), quoteId = (q.quoteId as string).replace(/^0x/, '').toLowerCase().padStart(32, '0');
  const owner = r.owner, recipient = r.recipient.toLowerCase();
  const order: MayanSwiftOrder = { owner, recipient, destination: destination.chain, lockedMint: lockedNative ? 'native' : best.locked, lockedNative,
    lockedDecimals: best.lockedDecimals, amount: BigInt(r.amount), amountInMin: best.amountInMin,
    tokenOut: r.outputToken.kind === 'NATIVE' ? '0'.repeat(64) : r.outputToken.address!.toLowerCase().slice(2).padStart(64, '0'), amountOutMin: best.amountOutMin,
    cancelFee: best.cancelFee, refundFee: best.refundFee, deadline: BigInt(q.deadline64 as string), auctionMode: q.swiftAuctionMode as number,
    protocolBps: (q.protocolBps as number | undefined) ?? 0, randomKey: quoteId + memoHex };
  const accounts = mayanSwiftAccounts(order), init = mayanSwiftInitInstruction(order);
  const sdkQuote = { ...Object.fromEntries(SWIFT_QUOTE_FIELDS.filter(k => q[k] !== undefined).map(k => [k, q[k]])), memoHex: '0x' + memoHex,
    fromToken: pick(q.fromToken, ['contract', 'decimals', 'mint', 'standard', 'wChainId', 'symbol']),
    toToken: pick(q.toToken, ['contract', 'decimals', 'wChainId', 'standard', 'symbol']) };
  const expiresMs = Math.min(r.nowMs + r.reviewTtlSeconds * 1000, Number(order.deadline) * 1000);
  const eta = typeof q.etaSeconds === 'number' && Number.isFinite(q.etaSeconds) ? Math.max(0, Math.min(86_400, Math.round(q.etaSeconds))) : 0;
  const hash = rawHash(raw), outToken = r.outputToken.kind === 'NATIVE' ? { ...r.outputToken } : { ...r.outputToken, address: r.outputToken.address!.toLowerCase() };
  return canonicalizeUniversalRoute({ format: 'flofi.universal-route.v1', provider: 'mayan', protocol: MAYAN_SWIFT_PROTOCOL, sourceChain: r.source.chain,
    destinationChain: r.destination.chain, inputToken: { ...r.inputToken }, outputToken: outToken, inputAmount: r.amount, expectedOutput: best.expected.toString(),
    minimumOutput: best.minimum.toString(), slippageBps: r.slippageBps, depositor: owner, recipient, refundAddress: owner,
    steps: [{ kind: 'BRIDGE', protocol: MAYAN_SWIFT_PROTOCOL, fromChain: r.source.chain, toChain: r.destination.chain, fromToken: r.inputToken.address ?? 'native',
      toToken: outToken.address ?? 'native', amountIn: r.amount, amountOut: best.expected.toString() }],
    // Swift's cancel and refund fees are charged only if the order is refunded; nothing is deducted from a fulfilled order's output.
    fees: [],
    source: { ecosystem: 'SOLANA', chainId: r.source.chain, instruction: { programId: init.programId, data: '0x' + Buffer.from(init.data).toString('hex'),
      accounts: init.accounts.map(a => ({ ...a })) } },
    order: { kind: MAYAN_SWIFT_KIND, orderId: accounts.orderHash, orderData: { mode: 'SWIFT', state: accounts.state, lockedMint: order.lockedMint, lockedNative,
      lockedDecimals: order.lockedDecimals, amountInMin: order.amountInMin.toString(), amountOutMin: order.amountOutMin.toString(), cancelFee: order.cancelFee.toString(),
      refundFee: order.refundFee.toString(), deadline: order.deadline.toString(), auctionMode: order.auctionMode, protocolBps: order.protocolBps, randomKey: order.randomKey,
      destinationChain: mayanSwiftWormholeChain(destination.chain), quote: sdkQuote },
      solver: MAYAN_SWIFT_EVM, deadline: Number(order.deadline), depository: MAYAN_SWIFT_V2_PROGRAM,
      // An order no solver fulfils before its deadline is refunded on Solana, to the owner, in the token it locked (less Mayan's cancel and refund fees).
      refunds: [{ chainId: SOLANA_MAINNET, recipient: owner, currency: lockedNative ? 'native' : order.lockedMint }] },
    destination: { additionalAuthorization: 'NONE' },
    quote: { id: 'mayan-swift-' + quoteId, rawHash: hash, quotedAt: iso(r.nowMs), expiresAt: iso(expiresMs), estimatedDurationSeconds: eta } });
}
const pick = (value: unknown, keys: readonly string[]) => isObject(value) ? Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]])) : {};
void MAYAN_CPI_PROXY;

/** Mayan's official source-swap API (the SDK's `getSwapEvm`): the router and calldata the Forwarder runs to swap the input into USDC. */
export type MayanEvmSwapReader = (q: Record<string, unknown>, r: UniversalQuoteRequest) => Promise<{ router: string; calldata: string }>;
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the best executable EVM-source Mayan route for a request. Every FAST_MCTP quote Mayan returns for this exact
 * request is a candidate (bridge or auction order, direct USDC or with a source swap); each is judged on its provable minimum and the owner's
 * slippage bound, the highest minimum wins (ties: the quote without a swap or auction, then Mayan's order). Only the winner's swap calldata is
 * read from Mayan's API. Mayan's own mode names never reach the owner as a choice to make.
 */
export async function normalizeMayanEvmQuote(raw: unknown, r: UniversalQuoteRequest, swapReader: MayanEvmSwapReader, entropy: Uint8Array = randomBytes(32), auction?: boolean): Promise<UniversalRoute> {
  const refused = providerHttpError(raw);
  if (refused) fail(/SDK_VERSION/i.test(refused.message) ? 'MAYAN_API_VERSION_REJECTED_UNAVAILABLE' : providerRefusalCode('MAYAN', refused));
  if (!mayanExecutesPair(r) || r.source.ecosystem !== 'EVM') fail('MAYAN_ROUTE_NOT_EXECUTABLE');
  if (!isObject(raw) || !Array.isArray(raw.quotes)) fail('MAYAN_RESPONSE_INVALID');
  const eligible = (raw as { quotes: unknown[] }).quotes.filter(isObject).filter(q => (auction === undefined || q.hasAuction === auction) && isMayanEvmQuote(q, r));
  if (!eligible.length) fail('MAYAN_NO_ROUTE');
  let refusal = 'MAYAN_NO_ROUTE';
  const judged = eligible.flatMap(q => {
    try {
      const terms = mayanEvmTerms(q, r);
      // The owner's slippage bound applies to the provable minimum exactly as to any provider's guaranteed minimum.
      if (terms.minimum < mayanSlippageBound(terms.expected, r.slippageBps, terms.order !== null, r.outputToken.decimals)) { refusal = 'MAYAN_MINIMUM_BELOW_SLIPPAGE'; return []; }
      return [{ q, terms }];
    } catch (cause) { refusal = cause instanceof Error ? cause.message : refusal; return []; }
  });
  const simple = (t: MayanEvmTerms) => (t.middleMin === null ? 0 : 1) + (t.order ? 1 : 0);
  judged.sort((a, b) => a.terms.minimum !== b.terms.minimum ? (b.terms.minimum > a.terms.minimum ? 1 : -1) : simple(a.terms) - simple(b.terms));
  const best = judged[0] ?? fail(refusal);
  const swap = best.terms.middleMin === null ? undefined : { token: r.inputToken.kind === 'NATIVE' ? null : r.inputToken.address!.toLowerCase(),
    ...await swapReader(best.q, r), middleMin: best.terms.middleMin };
  return evmRoute(raw, best.q, r, best.terms, entropy, swap);
}

/** The EVM-source route: approve Mayan's Forwarder for exactly the input (no approval for native ETH), then the Forwarder call (mayan-evm.ts). */
function evmRoute(raw: unknown, q: Record<string, unknown>, r: UniversalQuoteRequest, terms: MayanEvmTerms, entropy: Uint8Array,
  swap: MayanEvmIntent['swap']): UniversalRoute {
  const source = mayanDestinationOfMayanChain(r.source.providers.mayan)!, solanaOut = r.destination.chain === SOLANA_MAINNET;
  const destination = solanaOut ? null : mayanDestinationOfMayanChain(r.destination.providers.mayan)!;
  const owner = r.owner.toLowerCase(), recipient = solanaOut ? r.recipient : r.recipient.toLowerCase(), dest = r.destination.chain;
  const usdcOut = solanaOut ? MAYAN_SOURCE_USDC : destination!.usdc, order = terms.order ?? undefined;
  const intent: MayanEvmIntent = { source: source.chain, destination: dest, owner, recipient, amount: BigInt(r.amount), redeemFee: terms.redeemFee,
    circleMaxFee: terms.circleMaxFee, minFinality: terms.minFinality, minimum: terms.minimum, ...swap ? { swap } : {}, ...order ? { order } : {} };
  const data = mayanEvmDepositData(intent), value = mayanEvmDepositValue(intent);
  const expiresMs = Math.min(r.nowMs + r.reviewTtlSeconds * 1000, order ? Number(order.deadline) * 1000 : Infinity);
  const eta = typeof q.etaSeconds === 'number' && Number.isFinite(q.etaSeconds) ? Math.max(0, Math.min(86_400, Math.round(q.etaSeconds))) : 0;
  const hash = rawHash(raw), inToken = swap ? swap.token : source.usdc;
  const line = (kind: 'RELAYER_DESTINATION_GAS' | 'BRIDGE_OTHER', label: string, amount: bigint) => amount > 0n
    ? [{ kind, label, chainId: dest, token: usdcOut, decimals: 6, symbol: 'USDC', amount: amount.toString(), included: true, recipient: null }] : [];
  const outToken = { ...r.outputToken, ...r.outputToken.kind === 'TOKEN' ? { address: solanaOut ? r.outputToken.address! : r.outputToken.address!.toLowerCase() } : {} };
  return canonicalizeUniversalRoute({ format: 'flofi.universal-route.v1', provider: 'mayan', protocol: MAYAN_PROTOCOL, sourceChain: r.source.chain, destinationChain: dest,
    inputToken: { ...r.inputToken, ...inToken ? { address: inToken } : {} }, outputToken: outToken, inputAmount: r.amount,
    expectedOutput: terms.expected.toString(), minimumOutput: terms.minimum.toString(), slippageBps: r.slippageBps, depositor: owner, recipient, refundAddress: owner,
    steps: [{ kind: 'BRIDGE', protocol: MAYAN_PROTOCOL, fromChain: r.source.chain, toChain: dest, fromToken: inToken ?? 'native', toToken: outToken.address ?? 'native',
      amountIn: r.amount, amountOut: terms.expected.toString() }],
    fees: [...line('RELAYER_DESTINATION_GAS', 'Mayan redeem relayer fee', terms.redeemFee), ...line('BRIDGE_OTHER', 'Circle fast transfer fee (at most)', terms.circleMaxFee),
      ...line('BRIDGE_OTHER', 'Mayan protocol fee (estimate, at most 1%)', terms.protocolFeeEstimate)],
    source: { ecosystem: 'EVM', chainId: r.source.chain, approval: inToken === null ? null : { token: inToken, spender: MAYAN_FORWARDER, amount: r.amount },
      deposit: { to: MAYAN_FORWARDER, data, value: value.toString() } },
    order: { kind: 'MAYAN_FAST_MCTP_EVM_V1', orderId: mayanEvmOrderId(hash, owner, entropy),
      orderData: { mode: order ? 'FAST_MCTP_ORDER' : 'FAST_MCTP_BRIDGE', redeemFee: terms.redeemFee.toString(), circleMaxFee: terms.circleMaxFee.toString(),
        minFinalityThreshold: terms.minFinality, sourceDomain: source.domain, destinationDomain: solanaOut ? 5 : destination!.domain,
        mintRecipient: solanaOut ? MAYAN_SOLANA_MINT_RECIPIENT : MAYAN_EVM_FAST_MCTP,
        forwarder: MAYAN_FORWARDER,
        ...swap ? { swap: { token: swap.token, router: swap.router, calldata: swap.calldata, middleMin: swap.middleMin.toString() } } : {},
        ...order ? { order: { tokenOut: order.tokenOut, amountOutMin: order.amountOutMin.toString(), refundFee: order.refundFee.toString(), deadline: order.deadline.toString() } } : {} },
      solver: MAYAN_EVM_FAST_MCTP, deadline: order ? Number(order.deadline) : Math.floor(expiresMs / 1000) + 600, depository: MAYAN_FORWARDER,
      // An order its auction does not fulfil before its deadline is refunded to the recipient in the destination's USDC (minus Mayan's refund fee).
      refunds: order ? [{ chainId: dest, recipient, currency: usdcOut }] : [] },
    destination: { additionalAuthorization: 'NONE' },
    quote: { id: typeof q.quoteId === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(q.quoteId) ? q.quoteId : 'mayan-' + hash.slice(2, 34), rawHash: hash, quotedAt: iso(r.nowMs),
      expiresAt: iso(expiresMs), estimatedDurationSeconds: eta } });
}

/** Mayan's explorer status for a source signature. `clientStatus` is the official summary; the redeem hash is only a candidate. */
export function normalizeMayanStatus(raw: unknown): ProviderStatusHint {
  const refused = providerHttpError(raw);
  if (refused || !isObject(raw)) return { source: 'mayan.status', status: refused?.status === 404 ? 'NOT_FOUND' : 'UNKNOWN', sourceTxHashes: [], destinationTxHashes: [],
    refundTxHashes: [], failReason: null, rawHash: rawHash(raw) };
  const client = String(raw.clientStatus ?? ''), hash = (v: unknown) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? [v.toLowerCase()]
    : typeof v === 'string' && SOLANA_SIGNATURE.test(v) ? [v] : [];
  const status: ProviderStatus = client === 'COMPLETED' ? 'FILLED' : client === 'REFUNDED' ? 'REFUNDED' : client === 'FAILED' ? 'FAILED'
    : client === 'INPROGRESS' ? 'PENDING' : 'UNKNOWN';
  const destination = [...new Set([...hash(raw.redeemTxHash), ...hash(raw.fulfillTxHash)])];
  return { source: 'mayan.status', status, sourceTxHashes: typeof raw.sourceTxHash === 'string' && (SOLANA_SIGNATURE.test(raw.sourceTxHash) ||
    /^0x[0-9a-fA-F]{64}$/.test(raw.sourceTxHash)) ? [raw.sourceTxHash.startsWith('0x') ? raw.sourceTxHash.toLowerCase() : raw.sourceTxHash] : [],
    destinationTxHashes: destination, refundTxHashes: [...new Set([...hash(raw.refundTxHash), ...hash(raw.cancelTxHash)])], failReason: null, rawHash: rawHash(raw) };
}

export function createMayanProvider(config: { readonly http: UniversalHttp; readonly api?: string; readonly explorer?: string; readonly circleIris?: string;
  readonly sdkVersion?: string; readonly randomKey?: () => number; readonly entropy?: () => Uint8Array; readonly swiftEntropy?: () => Uint8Array }): MayanProviderAdapter {
  const P = UNIVERSAL_ROUTER_DEPLOYMENT.providers.mayan;
  const api = config.api ?? P.api, explorer = config.explorer ?? P.explorer, sdkVersion = config.sdkVersion ?? P.sdkVersion;
  const seed = config.randomKey ?? (() => randomInt(0, 65_536));
  async function candidates(request: UniversalQuoteRequest, options?: UniversalHttpOptions, mode?: boolean | MayanMode): Promise<UniversalRoute[]> {
    if (!mayanExecutesPair(request)) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
    const auction = mode === 'FAST_MCTP_ORDER' ? true : mode === 'FAST_MCTP_BRIDGE' ? false : typeof mode === 'boolean' ? mode : undefined;
    const raw = await config.http.get(`${api}/quote?${mayanQuoteParams(request, sdkVersion)}`, undefined, options);
    // One response per intent. Retain the best of each executable mode until Review succeeds.
    const modes = new Set(isObject(raw) && Array.isArray(raw.quotes) ? raw.quotes.filter(isObject)
      .filter(q => isMayanDirectQuote(q, request)).map(q => q.hasAuction) : []);
    const swaps = new Map<string, Promise<unknown>>();
    const build = async (mode?: boolean) => {
      if (request.source.ecosystem === 'SOLANA') return normalizeMayanQuote(raw, request, seed(), mode);
      return normalizeMayanEvmQuote(raw, request, async (q, r) => {
        // The SDK's getSwapEvm: Mayan's router and calldata for swapping exactly this input into the source USDC, sent by the Forwarder.
        const params = new URLSearchParams({ forwarderAddress: MAYAN_FORWARDER, fromToken: String((q.fromToken as Record<string, unknown>).contract),
          middleToken: String(q.fastMctpInputContract), slippageBps: String(q.slippageBps ?? r.slippageBps), amountIn64: String(q.effectiveAmountIn64),
          chainName: String(q.fromChain), userWallet: r.owner, destinationWallet: r.recipient, sdkVersion });
        const url = `${api}/get-swap/evm?${params}`;
        if (!swaps.has(url)) swaps.set(url, config.http.get(url, undefined, options));
        const swap = await swaps.get(url);
        if (providerHttpError(swap) || !isObject(swap) || typeof swap.swapRouterAddress !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(swap.swapRouterAddress) ||
            typeof swap.swapRouterCalldata !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(swap.swapRouterCalldata)) fail('MAYAN_SWAP_UNAVAILABLE');
        return { router: (swap as { swapRouterAddress: string }).swapRouterAddress.toLowerCase(), calldata: (swap as { swapRouterCalldata: string }).swapRouterCalldata.toLowerCase() };
      }, config.entropy?.() ?? randomBytes(32), mode);
    };
    // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: a Solana source also offers a Swift order (any classic-SPL or native input) from the same response.
    const swift = request.source.ecosystem === 'SOLANA' && isObject(raw) && Array.isArray(raw.quotes) && raw.quotes.filter(isObject).some(q => isMayanSwiftQuote(q, request));
    const swiftRoute = async () => normalizeMayanSwiftQuote(raw, request, config.swiftEntropy?.() ?? randomBytes(16));
    if (mode === 'SWIFT') return [await swiftRoute()];
    const fast = modes.size === 0 ? [] : auction !== undefined || modes.size < 2 ? [() => build(auction)] : [() => build(false), () => build(true)];
    if (auction !== undefined) return [await build(auction)];
    const tasks = [...fast, ...swift ? [swiftRoute] : []];
    if (!tasks.length) return [await build(auction)];
    const results = await Promise.allSettled(tasks.map(task => task()));
    const routes = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (!routes.length) throw (results[0] as PromiseRejectedResult).reason;
    return routes.sort((a, b) => BigInt(a.minimumOutput) === BigInt(b.minimumOutput) ? 0 : BigInt(a.minimumOutput) > BigInt(b.minimumOutput) ? -1 : 1);
  }
  return Object.freeze({ id: 'mayan', circleIris: config.circleIris ?? P.circleIris, circle: config.http, executes: mayanExecutesPair, candidates,
    swiftBuilder: createMayanSwiftBuilder({ http: config.http, api, sdkVersion }),
    quote: async (request: UniversalQuoteRequest, options?: UniversalHttpOptions, mode?: boolean | MayanMode) => (await candidates(request, options, mode))[0]!,
    status: async (signature: string) => {
      // A Solana signature, or (BUILD-FLOFI-MULTICHAIN-COVERAGE-001) an EVM source transaction hash: Mayan's explorer indexes both.
      if (!SOLANA_SIGNATURE.test(signature) && !/^0x[0-9a-f]{64}$/.test(signature)) fail('MAYAN_STATUS_INVALID');
      return normalizeMayanStatus(await config.http.get(`${explorer}/swap/trx/${signature}`));
    } });
}
