// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MAYAN-INTEGRATION-001: Mayan as an executable routing provider of the universal router, beside Relay.
 *
 * Executable mode: Mayan's direct FAST_MCTP bridge (Circle CCTP V2, standard finality, no auction, no swap, no gas drop, no referrer, no
 * custom payload) from Solana USDC to native USDC on Base, Arbitrum One or Ethereum (BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the destination is the
 * request's, each with its own pinned Circle deployments and domain). Its quote is a claim; FloFi accepts only a quote whose terms its own builder reproduces
 * (`mayanInitBridgeLedger`, the layout of the official swap-sdk `createFastMctpBridgeLedgerInstruction`) and whose minimum it can prove:
 *  - the owner pays and relays (no Mayan Solana relayer signer); the Circle fee must be zero and the finality threshold standard (2000);
 *  - the guaranteed minimum is the contract's own floor: input minus the redeem fee, minus FastMCTP's protocol fee at its 100 bps cap
 *    (`mayanDirectFloor`). The direct hook carries no amountOutMin, so Mayan's own quoted minimum is never used as a guarantee;
 *  - that floor must satisfy the owner's slippage bound like any other provider's minimum (no preference, no exception).
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001: also from an EVM source (native USDC on Base, Arbitrum One or Ethereum to native USDC on another of them)
 * through Mayan's Forwarder, as the official SDK builds it (mayan-evm.ts). There Mayan quotes Circle's fast finality with a Circle fee cap
 * (`circleMaxFee64`): the floor then subtracts that cap too.
 * Every other Mayan mode (auction/swap FAST_MCTP, Swift, Wormhole MCTP, EVM → Solana, other assets) is discovered and shown, never executed: its
 * lifecycle (auction refunds, solver fulfilment, swaps, a Solana-side redemption proof) is not verified end to end here.
 * Server-side and read-only: nothing here can sign or send. The message account key is created only while the Review is compiled.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { canonicalizeUniversalRoute, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { publicKeyBytes } from '@defi-workflow-engine/reference-compiler';
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { providerHttpError, providerRefusalCode, type UniversalHttp, type UniversalHttpOptions } from './http.ts';
import type { ProviderStatus, ProviderStatusHint, UniversalQuoteRequest } from './relay-provider.ts';
import { MAYAN_CCTP, MAYAN_EVM_FAST_MCTP, MAYAN_FAST_MCTP_PROGRAM, MAYAN_SOURCE_USDC, mayanDestinationOfMayanChain, mayanDirectFloor, mayanInitBridgeLedger } from './mayan-cctp.ts';
import { MAYAN_FORWARDER, mayanEvmDepositData, mayanEvmOrderId } from './mayan-evm.ts';

export const MAYAN_PROTOCOL = 'mayan-fast-mctp';
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const fail = (code: string): never => { throw new Error(code); };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const rawHash = (raw: unknown) => '0x' + createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export type MayanProviderAdapter = {
  readonly id: 'mayan';
  /** Whether this request is an executable direct pair (Solana USDC → Base, Arbitrum One or Ethereum USDC). Anything else is never quoted for execution. */
  readonly executes: (request: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'>) => boolean;
  readonly quote: (request: UniversalQuoteRequest) => Promise<UniversalRoute>;
  /** Mayan's swap status by source signature: a hint naming candidate destination transactions, never settlement proof. */
  readonly status: (sourceSignature: string) => Promise<ProviderStatusHint>;
  readonly circleIris: string;
  /** Read-only transport for Circle's Iris attestation API (the same bounded client as the quotes). */
  readonly circle: Pick<UniversalHttp, 'get'>;
};

/** The quote request Mayan's official SDK sends (fetchQuote), with the SDK version its API expects. */
export function mayanQuoteParams(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount' | 'slippageBps'>, sdkVersion: string) {
  // Mayan encodes every native coin (SOL included) as the zero address.
  const token = (t: UniversalQuoteRequest['inputToken']) => t.kind === 'NATIVE' ? '0x0000000000000000000000000000000000000000' : t.address!;
  return new URLSearchParams({ amountIn64: r.amount, fromToken: token(r.inputToken), fromChain: r.source.providers.mayan ?? '', toToken: token(r.outputToken),
    toChain: r.destination.providers.mayan ?? '', slippageBps: String(r.slippageBps), gasDrop: '0', swift: 'true', mctp: 'true', fastMctp: 'true', wormhole: 'true',
    gasless: 'false', onlyDirect: 'false', fullList: 'true', sdkVersion });
}

export function mayanExecutesPair(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'>): boolean {
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan), source = mayanDestinationOfMayanChain(r.source.providers.mayan);
  const sourceUsdc = r.source.providers.mayan === 'solana' ? r.inputToken.address === MAYAN_SOURCE_USDC
    : source !== null && source.chain === r.source.chain && source.chain !== destination?.chain && r.inputToken.address?.toLowerCase() === source.usdc;
  return sourceUsdc && destination !== null && destination.chain === r.destination.chain && r.inputToken.kind === 'TOKEN' &&
    r.outputToken.kind === 'TOKEN' && r.outputToken.address?.toLowerCase() === destination.usdc && r.inputToken.decimals === 6 && r.outputToken.decimals === 6;
}

/** Whether one Mayan quote is the executable direct FAST_MCTP bridge for this request (field by field, nothing inferred). */
export function isMayanDirectQuote(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount'>): boolean {
  const from = isObject(q.fromToken) ? q.fromToken : {}, to = isObject(q.toToken) ? q.toToken : {};
  const destination = mayanDestinationOfMayanChain(r.destination.providers.mayan);
  if (mayanExecutesPair(r) && r.source.ecosystem === 'EVM') return isMayanEvmDirectQuote(q, r);
  return mayanExecutesPair(r) && destination !== null && q.type === 'FAST_MCTP' && q.hasAuction === false && q.onlyBridging === true && (q.referrerBps ?? 0) === 0 &&
    q.fromChain === 'solana' && q.toChain === destination.mayanChain && from.contract === MAYAN_SOURCE_USDC && typeof to.contract === 'string' &&
    to.contract.toLowerCase() === destination.usdc && from.decimals === 6 && to.decimals === 6 && q.effectiveAmountIn64 === r.amount &&
    (q.fastMctpInputContract === undefined || q.fastMctpInputContract === MAYAN_SOURCE_USDC) && (q.gasDrop ?? 0) === 0 && !q.relayer &&
    q.circleMaxFee64 === MAYAN_CCTP.circleMaxFee.toString() && q.fastMctpMinFinality === MAYAN_CCTP.minFinalityThreshold &&
    typeof q.redeemRelayerFee64 === 'string' && UNITS.test(q.redeemRelayerFee64) && typeof q.expectedAmountOutBaseUnits === 'string' &&
    UNITS.test(q.expectedAmountOutBaseUnits) && (q.solanaRelayerFee64 === undefined || q.solanaRelayerFee64 === '0');
}

/** An EVM-source direct quote (Base, Arbitrum One, Ethereum USDC → another of them), field by field: Mayan FastMCTP, USDC in, no swap or auction. */
function isMayanEvmDirectQuote(q: Record<string, unknown>, r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken' | 'amount'>): boolean {
  const from = isObject(q.fromToken) ? q.fromToken : {}, to = isObject(q.toToken) ? q.toToken : {};
  const source = mayanDestinationOfMayanChain(r.source.providers.mayan), destination = mayanDestinationOfMayanChain(r.destination.providers.mayan);
  const lower = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : null;
  return source !== null && destination !== null && q.type === 'FAST_MCTP' && q.hasAuction === false && q.onlyBridging === true && (q.referrerBps ?? 0) === 0 &&
    q.fromChain === source.mayanChain && q.toChain === destination.mayanChain && lower(from.contract) === source.usdc && lower(to.contract) === destination.usdc &&
    from.decimals === 6 && to.decimals === 6 && q.effectiveAmountIn64 === r.amount && lower(q.fastMctpInputContract) === source.usdc &&
    lower(q.fastMctpMayanContract) === MAYAN_EVM_FAST_MCTP && (q.gasDrop ?? 0) === 0 && !q.relayer && typeof q.circleMaxFee64 === 'string' && UNITS.test(q.circleMaxFee64) &&
    Number.isInteger(q.fastMctpMinFinality) && (q.fastMctpMinFinality as number) >= 1 && (q.fastMctpMinFinality as number) <= 2000 &&
    typeof q.redeemRelayerFee64 === 'string' && UNITS.test(q.redeemRelayerFee64) && typeof q.expectedAmountOutBaseUnits === 'string' &&
    UNITS.test(q.expectedAmountOutBaseUnits) && (q.solanaRelayerFee64 === undefined || q.solanaRelayerFee64 === '0');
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
 * A verified direct FAST_MCTP quote as a canonical universal route; `randomKey` is the Solana ledger seed and `entropy` the EVM order identity's
 * randomness (both fresh for every quote).
 */
export function normalizeMayanQuote(raw: unknown, r: UniversalQuoteRequest, randomKey: number, entropy: Uint8Array = randomBytes(32)): UniversalRoute {
  const refused = providerHttpError(raw);
  if (refused) fail(/SDK_VERSION/i.test(refused.message) ? 'MAYAN_API_VERSION_REJECTED_UNAVAILABLE' : providerRefusalCode('MAYAN', refused));
  if (!mayanExecutesPair(r)) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
  if (!isObject(raw) || !Array.isArray(raw.quotes)) fail('MAYAN_RESPONSE_INVALID');
  const direct = (raw as { quotes: unknown[] }).quotes.filter(isObject).filter(q => isMayanDirectQuote(q, r));
  if (direct.length !== 1) fail(direct.length ? 'MAYAN_QUOTE_AMBIGUOUS' : 'MAYAN_NO_ROUTE');
  const q = direct[0]!, terms = mayanDirectTerms(q, r.amount);
  // The owner's slippage bound applies to the provable floor exactly as to any provider's guaranteed minimum.
  if (terms.minimum < terms.expected * BigInt(10_000 - r.slippageBps) / 10_000n) fail('MAYAN_MINIMUM_BELOW_SLIPPAGE');
  if (r.source.ecosystem === 'EVM') return evmRoute(raw, q, r, terms, entropy);
  const recipient = r.recipient.toLowerCase(), destination = mayanDestinationOfMayanChain(r.destination.providers.mayan)!;
  const init = mayanInitBridgeLedger({ owner: r.owner, recipient, randomKey, amount: BigInt(r.amount), minimum: terms.minimum, redeemFee: terms.redeemFee,
    maxFee: MAYAN_CCTP.circleMaxFee, destination: destination.chain });
  const expiresMs = r.nowMs + r.reviewTtlSeconds * 1000, eta = typeof q.etaSeconds === 'number' && Number.isFinite(q.etaSeconds) ? Math.max(0, Math.min(86_400, Math.round(q.etaSeconds))) : 0;
  const hash = rawHash(raw), USDC = destination.usdc, base = r.destination.chain;
  return canonicalizeUniversalRoute({ format: 'flofi.universal-route.v1', provider: 'mayan', protocol: MAYAN_PROTOCOL, sourceChain: r.source.chain, destinationChain: base,
    inputToken: { ...r.inputToken, symbol: 'USDC' }, outputToken: { ...r.outputToken, address: USDC, symbol: 'USDC' }, inputAmount: r.amount,
    expectedOutput: terms.expected.toString(), minimumOutput: terms.minimum.toString(), slippageBps: r.slippageBps, depositor: r.owner, recipient, refundAddress: r.owner,
    steps: [{ kind: 'BRIDGE', protocol: MAYAN_PROTOCOL, fromChain: r.source.chain, toChain: base, fromToken: MAYAN_SOURCE_USDC, toToken: USDC, amountIn: r.amount,
      amountOut: terms.expected.toString() }],
    fees: [
      ...terms.redeemFee > 0n ? [{ kind: 'RELAYER_DESTINATION_GAS' as const, label: 'Mayan redeem relayer fee', chainId: base, token: USDC, decimals: 6, symbol: 'USDC',
        amount: terms.redeemFee.toString(), included: true, recipient: null }] : [],
      ...terms.protocolFeeEstimate > 0n ? [{ kind: 'BRIDGE_OTHER' as const, label: 'Mayan protocol fee (estimate, at most 1%)', chainId: base, token: USDC, decimals: 6,
        symbol: 'USDC', amount: terms.protocolFeeEstimate.toString(), included: true, recipient: null }] : []],
    source: { ecosystem: 'SOLANA', chainId: r.source.chain, instruction: { programId: init.programId, accounts: init.accounts, data: '0x' + init.data.toString('hex') } },
    order: { kind: 'MAYAN_FAST_MCTP_V1', orderId: '0x' + Buffer.from(publicKeyBytes(init.ledger)).toString('hex'),
      orderData: { mode: 'FAST_MCTP_BRIDGE', ledger: init.ledger, ledgerSeed: randomKey, redeemFee: terms.redeemFee.toString(), circleMaxFee: MAYAN_CCTP.circleMaxFee.toString(),
        minFinalityThreshold: MAYAN_CCTP.minFinalityThreshold, sourceDomain: MAYAN_CCTP.sourceDomain, destinationDomain: destination.domain,
        mintRecipient: MAYAN_EVM_FAST_MCTP },
      solver: MAYAN_EVM_FAST_MCTP, deadline: Math.floor(expiresMs / 1000) + 600, depository: MAYAN_FAST_MCTP_PROGRAM, refunds: [] },
    destination: { additionalAuthorization: 'NONE' },
    quote: { id: typeof q.quoteId === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(q.quoteId) ? q.quoteId : 'mayan-' + hash.slice(2, 34), rawHash: hash, quotedAt: iso(r.nowMs),
      expiresAt: iso(expiresMs), estimatedDurationSeconds: eta } });
}

/** The EVM-source route: approve Mayan's Forwarder for exactly the input, then `forwardERC20(..., FastMCTP, bridge(...))` (mayan-evm.ts). */
function evmRoute(raw: unknown, q: Record<string, unknown>, r: UniversalQuoteRequest, terms: ReturnType<typeof mayanDirectTerms>, entropy: Uint8Array): UniversalRoute {
  const source = mayanDestinationOfMayanChain(r.source.providers.mayan)!, destination = mayanDestinationOfMayanChain(r.destination.providers.mayan)!;
  const owner = r.owner.toLowerCase(), recipient = r.recipient.toLowerCase(), minFinality = q.fastMctpMinFinality as number;
  const data = mayanEvmDepositData({ source: source.chain, destination: destination.chain, owner, recipient, amount: BigInt(r.amount), redeemFee: terms.redeemFee,
    circleMaxFee: terms.circleMaxFee, minFinality, minimum: terms.minimum });
  const expiresMs = r.nowMs + r.reviewTtlSeconds * 1000, eta = typeof q.etaSeconds === 'number' && Number.isFinite(q.etaSeconds) ? Math.max(0, Math.min(86_400, Math.round(q.etaSeconds))) : 0;
  const hash = rawHash(raw), out = destination.usdc, dest = r.destination.chain;
  const line = (kind: 'RELAYER_DESTINATION_GAS' | 'BRIDGE_OTHER', label: string, amount: bigint) => amount > 0n
    ? [{ kind, label, chainId: dest, token: out, decimals: 6, symbol: 'USDC', amount: amount.toString(), included: true, recipient: null }] : [];
  return canonicalizeUniversalRoute({ format: 'flofi.universal-route.v1', provider: 'mayan', protocol: MAYAN_PROTOCOL, sourceChain: r.source.chain, destinationChain: dest,
    inputToken: { ...r.inputToken, address: source.usdc, symbol: 'USDC' }, outputToken: { ...r.outputToken, address: out, symbol: 'USDC' }, inputAmount: r.amount,
    expectedOutput: terms.expected.toString(), minimumOutput: terms.minimum.toString(), slippageBps: r.slippageBps, depositor: owner, recipient, refundAddress: owner,
    steps: [{ kind: 'BRIDGE', protocol: MAYAN_PROTOCOL, fromChain: r.source.chain, toChain: dest, fromToken: source.usdc, toToken: out, amountIn: r.amount,
      amountOut: terms.expected.toString() }],
    fees: [...line('RELAYER_DESTINATION_GAS', 'Mayan redeem relayer fee', terms.redeemFee), ...line('BRIDGE_OTHER', 'Circle fast transfer fee (at most)', terms.circleMaxFee),
      ...line('BRIDGE_OTHER', 'Mayan protocol fee (estimate, at most 1%)', terms.protocolFeeEstimate)],
    source: { ecosystem: 'EVM', chainId: r.source.chain, approval: { token: source.usdc, spender: MAYAN_FORWARDER, amount: r.amount },
      deposit: { to: MAYAN_FORWARDER, data, value: '0' } },
    order: { kind: 'MAYAN_FAST_MCTP_EVM_V1', orderId: mayanEvmOrderId(hash, owner, entropy),
      orderData: { mode: 'FAST_MCTP_BRIDGE', redeemFee: terms.redeemFee.toString(), circleMaxFee: terms.circleMaxFee.toString(), minFinalityThreshold: minFinality,
        sourceDomain: source.domain, destinationDomain: destination.domain, mintRecipient: MAYAN_EVM_FAST_MCTP, forwarder: MAYAN_FORWARDER },
      solver: MAYAN_EVM_FAST_MCTP, deadline: Math.floor(expiresMs / 1000) + 600, depository: MAYAN_FORWARDER, refunds: [] },
    destination: { additionalAuthorization: 'NONE' },
    quote: { id: typeof q.quoteId === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(q.quoteId) ? q.quoteId : 'mayan-' + hash.slice(2, 34), rawHash: hash, quotedAt: iso(r.nowMs),
      expiresAt: iso(expiresMs), estimatedDurationSeconds: eta } });
}

/** Mayan's explorer status for a source signature. `clientStatus` is the official summary; the redeem hash is only a candidate. */
export function normalizeMayanStatus(raw: unknown): ProviderStatusHint {
  const refused = providerHttpError(raw);
  if (refused || !isObject(raw)) return { source: 'mayan.status', status: refused?.status === 404 ? 'NOT_FOUND' : 'UNKNOWN', sourceTxHashes: [], destinationTxHashes: [],
    refundTxHashes: [], failReason: null, rawHash: rawHash(raw) };
  const client = String(raw.clientStatus ?? ''), hash = (v: unknown) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? [v.toLowerCase()] : [];
  const status: ProviderStatus = client === 'COMPLETED' ? 'FILLED' : client === 'REFUNDED' ? 'REFUNDED' : client === 'FAILED' ? 'FAILED'
    : client === 'INPROGRESS' ? 'PENDING' : 'UNKNOWN';
  const destination = [...new Set([...hash(raw.redeemTxHash), ...hash(raw.fulfillTxHash)])];
  return { source: 'mayan.status', status, sourceTxHashes: typeof raw.sourceTxHash === 'string' && (SOLANA_SIGNATURE.test(raw.sourceTxHash) ||
    /^0x[0-9a-fA-F]{64}$/.test(raw.sourceTxHash)) ? [raw.sourceTxHash.startsWith('0x') ? raw.sourceTxHash.toLowerCase() : raw.sourceTxHash] : [],
    destinationTxHashes: destination, refundTxHashes: [], failReason: null, rawHash: rawHash(raw) };
}

export function createMayanProvider(config: { readonly http: UniversalHttp; readonly api?: string; readonly explorer?: string; readonly circleIris?: string;
  readonly sdkVersion?: string; readonly randomKey?: () => number; readonly entropy?: () => Uint8Array }): MayanProviderAdapter {
  const P = UNIVERSAL_ROUTER_DEPLOYMENT.providers.mayan;
  const api = config.api ?? P.api, explorer = config.explorer ?? P.explorer, sdkVersion = config.sdkVersion ?? P.sdkVersion;
  const seed = config.randomKey ?? (() => randomInt(0, 65_536));
  return Object.freeze({ id: 'mayan', circleIris: config.circleIris ?? P.circleIris, circle: config.http, executes: mayanExecutesPair,
    quote: async (request: UniversalQuoteRequest, options?: UniversalHttpOptions) => {
      if (!mayanExecutesPair(request)) fail('MAYAN_ROUTE_NOT_EXECUTABLE');
      return normalizeMayanQuote(await config.http.get(`${api}/quote?${mayanQuoteParams(request, sdkVersion)}`, undefined, options), request, seed(),
        config.entropy?.() ?? randomBytes(32));
    },
    status: async (signature: string) => {
      // A Solana signature, or (BUILD-FLOFI-MULTICHAIN-COVERAGE-001) an EVM source transaction hash: Mayan's explorer indexes both.
      if (!SOLANA_SIGNATURE.test(signature) && !/^0x[0-9a-f]{64}$/.test(signature)) fail('MAYAN_STATUS_INVALID');
      return normalizeMayanStatus(await config.http.get(`${explorer}/swap/trx/${signature}`));
    } });
}
