// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: route discovery — every routing provider asked about one pair, every answer classified honestly.
 *
 *  EXECUTABLE               a live route FloFi verified and can execute: the universal router (Relay's Depository, verified byte for
 *                           byte) or the certified BUILD-ROUTER-001 Router (its USDC/USDG pairs through Across).
 *  LIVE_QUOTE               a live provider quote FloFi cannot execute yet (the reason is stated: no independent verifier for that
 *                           bridge's transactions, or a step shape FloFi refuses).
 *  SUPPORTED_BY_PROVIDER    the provider lists the route but returned no quote for this amount (minimums, limits).
 *  TEMPORARILY_UNAVAILABLE  the provider could not be reached or rate-limited us.
 *  NO_ROUTE                 the provider has no compatible bridge or liquidity for the pair.
 *
 * Discovery is read-only and informational: execution re-quotes, re-verifies and simulates everything (service.ts). Quotes need
 * addresses; without a connected wallet, fixed public quote subjects are used (no key exists for either), and the Review always
 * re-quotes for the real owner and recipient.
 */
import { UNIVERSAL_NETWORKS, UNIVERSAL_QUOTE_SUBJECTS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, type UniversalNetwork, type UniversalRoutingProvider, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { createLogger } from '@defi-workflow-engine/cloud-runtime';
import { providerHttpError, providerRefusalCode, type UniversalHttp, type UniversalHttpOptions } from './http.ts';
import { isMayanDirectQuote, isMayanSwiftQuote, mayanDirectTerms, mayanEvmTerms, mayanSlippageBound, mayanSwiftTerms } from './mayan-provider.ts';
import { normalizeRelayQuote, relayCurrency, relayQuoteBody, relayQuoteRefusal, relayQuoteUrl, RELAY_API, type UniversalQuoteRequest } from './relay-provider.ts';
import { LAYERZERO_PROTOCOL, layerZeroRequestRefusal, type LayerZeroOftAdapter } from './layerzero-oft.ts';

export type DiscoveryStatus = 'EXECUTABLE' | 'LIVE_QUOTE' | 'SUPPORTED_BY_PROVIDER' | 'TEMPORARILY_UNAVAILABLE' | 'NO_ROUTE' | 'BELOW_MINIMUM' | 'ABOVE_MAXIMUM' | 'INSUFFICIENT_LIQUIDITY' | 'INTERNAL_ERROR';
export type DiscoveryFee = { readonly label: string; readonly amount: string; readonly symbol: string; readonly decimals: number; readonly included: boolean; readonly chainId: string };
export type DiscoveryCandidate = {
  readonly provider: UniversalRoutingProvider; readonly bridge: string; readonly status: DiscoveryStatus;
  readonly executableBy: 'UNIVERSAL_ROUTER' | 'CERTIFIED_ROUTER' | null;
  readonly expectedOutput: string | null; readonly minimumOutput: string | null; readonly estimatedDurationSeconds: number | null;
  readonly fees: readonly DiscoveryFee[]; readonly reason: string | null; readonly quoteId: string | null; readonly expiresAt?: string;
  readonly recommendedSlippageBps?: number };
export type DiscoveryRequest = { readonly source: UniversalNetwork; readonly destination: UniversalNetwork; readonly inputToken: UniversalToken; readonly outputToken: UniversalToken;
  readonly amount: string; readonly slippageBps: number; readonly recommendSlippage?: true; readonly owner?: string; readonly recipient?: string; readonly inputTokenProgram?: string | null };
export type DiscoveryResult = { readonly format: 'flofi.universal-discovery.v1'; readonly sourceChain: string; readonly destinationChain: string;
  readonly inputToken: UniversalToken; readonly outputToken: UniversalToken; readonly amount: string; readonly observedAt: string;
  readonly quoteSubjects: 'OWNER' | 'PUBLIC_QUOTE_SUBJECT'; readonly candidates: readonly DiscoveryCandidate[];
  /** Index of the automatic choice: the executable candidate with the highest guaranteed minimum (by total cost beside a LayerZero route), or null. */ readonly recommended: number | null;
  readonly status: DiscoveryStatus;
  /**
   * BUILD-FLOFI-EXECUTION-PERFORMANCE-001 (optional for older producers): COMPLETE when every provider answered; PARTIAL when the discovery window
   * closed first (`pendingProviders` were aborted and appear as TEMPORARILY_UNAVAILABLE). Presentation only: never a financial input.
   */
  readonly completeness?: 'COMPLETE' | 'PARTIAL'; readonly pendingProviders?: readonly UniversalRoutingProvider[];
  readonly timing?: { readonly firstExecutableMs: number | null; readonly totalMs: number; readonly providers: readonly DiscoveryTiming[] } };
export const QUOTE_SUBJECTS = UNIVERSAL_QUOTE_SUBJECTS;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const AVAILABILITY = /_(HTTP_\d+|RATE_LIMITED|TIMEOUT|UNAVAILABLE|RESPONSE_TOO_LARGE|RESPONSE_INVALID|URL_INVALID)$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const units = (v: unknown) => typeof v === 'string' && UNITS.test(v) ? v : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
const seconds = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(86_400, Math.round(v)) : null;
const label = (v: unknown, fallback: string) => typeof v === 'string' && v.length ? v.slice(0, 80) : fallback;
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'PROVIDER_FAILED';
const candidate = (provider: UniversalRoutingProvider, bridge: string, status: DiscoveryStatus, patch: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate =>
  ({ provider, bridge, status, executableBy: null, expectedOutput: null, minimumOutput: null, estimatedDurationSeconds: null, fees: [], reason: null, quoteId: null, ...patch });
const failed = (provider: UniversalRoutingProvider, bridge: string, cause: unknown): DiscoveryCandidate => {
  const code = codeOf(cause);
  return candidate(provider, bridge, code === 'PROVIDER_FAILED' ? 'INTERNAL_ERROR' : 'TEMPORARILY_UNAVAILABLE', { reason: code });
};
const refusalStatus = (code: string): DiscoveryStatus => AVAILABILITY.test(code) ? 'TEMPORARILY_UNAVAILABLE'
  : code.endsWith('_AMOUNT_TOO_LOW') ? 'BELOW_MINIMUM' : code.endsWith('_AMOUNT_TOO_HIGH') ? 'ABOVE_MAXIMUM'
    : code.endsWith('_INSUFFICIENT_LIQUIDITY') ? 'INSUFFICIENT_LIQUIDITY' : 'NO_ROUTE';
const positiveQuote = (expected: unknown, minimum: unknown) => { const e = units(expected), m = units(minimum); return !!e && !!m && BigInt(m) > 0n && BigInt(e) >= BigInt(m); };
const sameAddress = (network: UniversalNetwork, a: unknown, b: string) => typeof a === 'string' && (network.ecosystem === 'EVM' ? a.toLowerCase() === b.toLowerCase() : a === b);
const tokenKey = (n: UniversalNetwork, t: UniversalToken, native: string) => t.kind === 'NATIVE' ? native : t.address!;

// --- Relay -------------------------------------------------------------------------------------------------------------
async function discoverRelay(http: UniversalHttp, api: string, r: UniversalQuoteRequest, headers: Record<string, string> | undefined, o: UniversalHttpOptions,
  recommendSlippage: boolean): Promise<DiscoveryCandidate> {
  let raw: unknown;
  try { raw = await http.post(relayQuoteUrl(api), relayQuoteBody(r, recommendSlippage), headers, o); } catch (cause) { return failed('relay', 'relay-depository', cause); }
  const refused = providerHttpError(raw);
  if (refused) {
    const code = relayQuoteRefusal(refused);
    return candidate('relay', 'relay-depository', refusalStatus(code), { reason: code });
  }
  try {
    // Relay computes its tolerance when the request omits slippageTolerance. Accept only the explicit numeric value from a verified quote.
    const tolerance = isObject(raw) && isObject(raw.details) && isObject(raw.details.slippageTolerance) ? raw.details.slippageTolerance.total : null;
    const bps = typeof tolerance === 'string' && /^[1-9][0-9]{0,2}$/.test(tolerance) ? Number(tolerance) : null;
    if (recommendSlippage && (bps === null || bps > UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS)) throw new Error('RELAY_RECOMMENDED_SLIPPAGE_INVALID');
    const route = normalizeRelayQuote(raw, recommendSlippage && bps !== null ? { ...r, slippageBps: bps } : r);
    return candidate('relay', 'relay-depository', 'EXECUTABLE', { executableBy: 'UNIVERSAL_ROUTER', expectedOutput: route.expectedOutput, minimumOutput: route.minimumOutput,
      expiresAt: route.quote.expiresAt, ...recommendSlippage ? { recommendedSlippageBps: route.slippageBps } : {},
      estimatedDurationSeconds: route.quote.estimatedDurationSeconds, quoteId: route.quote.id,
      fees: route.fees.map(f => ({ label: f.label, amount: f.amount, symbol: f.symbol, decimals: f.decimals, included: f.included, chainId: f.chainId })) });
  } catch (cause) {
    const code = codeOf(cause);
    if (code === 'RELAY_AMOUNT_TOO_LOW' || code.startsWith('RELAY_BITCOIN_DUST_')) return candidate('relay', 'relay-depository', 'BELOW_MINIMUM', { reason: code });
    // A real quote FloFi refused to execute (e.g. an origin swap through a router contract): shown with its reason, never executed.
    const details = isObject(raw) && isObject(raw.details) ? raw.details : {}, out = isObject(details.currencyOut) ? details.currencyOut : {};
    const inp = isObject(details.currencyIn) ? details.currencyIn : {}, it = isObject(inp.currency) ? inp.currency : {}, ot = isObject(out.currency) ? out.currency : {};
    const matches = inp.amount === r.amount && it.chainId === r.source.providers.relay.chainId && ot.chainId === r.destination.providers.relay.chainId &&
      sameAddress(r.source, it.address, relayCurrency(r.source, r.inputToken)) && sameAddress(r.destination, ot.address, relayCurrency(r.destination, r.outputToken)) &&
      it.decimals === r.inputToken.decimals && ot.decimals === r.outputToken.decimals &&
      (details.sender === undefined || sameAddress(r.source, details.sender, r.owner)) && (details.recipient === undefined || sameAddress(r.destination, details.recipient, r.recipient));
    const valid = matches && positiveQuote(out.amount, out.minimumAmount) && code !== 'RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED' && !/MISMATCH|INVALID|EXPIRED/.test(code);
    // An answer that holds no quote at all says nothing of the route: Relay could not be read, as with the other providers.
    return candidate('relay', 'relay-depository', valid ? 'LIVE_QUOTE' : isObject(raw) && isObject(raw.details) ? 'NO_ROUTE' : 'TEMPORARILY_UNAVAILABLE', { reason: code, expectedOutput: valid ? units(out.amount) : null, minimumOutput: valid ? units(out.minimumAmount) : null,
      estimatedDurationSeconds: seconds(details.timeEstimate) });
  }
}

// --- LI.FI -------------------------------------------------------------------------------------------------------------
async function discoverLifi(http: UniversalHttp, api: string, r: DiscoveryRequest, owner: string, recipient: string, headers: Record<string, string> | undefined,
  o: UniversalHttpOptions): Promise<DiscoveryCandidate[]> {
  const S = r.source, D = r.destination, native = (n: UniversalNetwork) => n.ecosystem === 'EVM' ? '0x0000000000000000000000000000000000000000' : '11111111111111111111111111111111';
  // BTC-NATIVE-001: LI.FI reaches Bitcoin only through deposit-address bridges FloFi does not verify; Bitcoin quotes come from Relay alone.
  if (r.source.ecosystem === 'BITCOIN' || r.destination.ecosystem === 'BITCOIN') return [candidate('lifi', 'lifi', 'NO_ROUTE', { reason: 'LIFI_BITCOIN_NOT_VERIFIED' })];
  let raw: unknown;
  try {
    raw = await http.post(`${api}/advanced/routes`, { fromChainId: S.providers.lifi.chainId, toChainId: D.providers.lifi.chainId, fromTokenAddress: tokenKey(S, r.inputToken, native(S)),
      toTokenAddress: tokenKey(D, r.outputToken, native(D)), fromAmount: r.amount, fromAddress: owner, toAddress: recipient,
      options: { slippage: r.slippageBps / 10_000, order: 'CHEAPEST', integrator: UNIVERSAL_ROUTER_DEPLOYMENT.providers.lifi.integrator, allowSwitchChain: false } }, headers, o);
  } catch (cause) { return [failed('lifi', 'lifi', cause)]; }
  const refused = providerHttpError(raw);
  if (refused) { const code = providerRefusalCode('LIFI', refused); return [candidate('lifi', 'lifi', refusalStatus(code), { reason: code })]; }
  if (!isObject(raw) || !Array.isArray(raw.routes)) return [candidate('lifi', 'lifi', 'TEMPORARILY_UNAVAILABLE', { reason: 'LIFI_RESPONSE_INVALID' })];
  const routes = isObject(raw) && Array.isArray(raw.routes) ? raw.routes.filter(isObject).slice(0, 12) : [];
  if (!routes.length) return [candidate('lifi', 'lifi', 'NO_ROUTE', { reason: 'LIFI_NO_ROUTE' })];
  return routes.map(route => {
    const steps = Array.isArray(route.steps) ? route.steps.filter(isObject) : [];
    const bridge = steps.map(s => label(s.tool, 'lifi')).join('>');
    const fees: DiscoveryFee[] = steps.flatMap(s => isObject(s.estimate) && Array.isArray(s.estimate.feeCosts) ? s.estimate.feeCosts.filter(isObject).flatMap(f => {
      const t = isObject(f.token) ? f.token : {}, amount = units(f.amount);
      return amount && amount !== '0' ? [{ label: label(f.name, 'LI.FI fee'), amount, symbol: label(t.symbol, 'TOKEN').slice(0, 24), decimals: Number.isSafeInteger(t.decimals) ? t.decimals as number : 0,
        included: f.included === true, chainId: t.chainId === D.providers.lifi.chainId ? D.chain : S.chain }] : [];
    }) : []);
    const duration = steps.reduce((sum, s) => sum + (isObject(s.estimate) ? seconds(s.estimate.executionDuration) ?? 0 : 0), 0);
    const input = isObject(route.fromToken) ? route.fromToken : {}, output = isObject(route.toToken) ? route.toToken : {};
    const matches = route.fromChainId === S.providers.lifi.chainId && route.toChainId === D.providers.lifi.chainId && route.fromAmount === r.amount &&
      sameAddress(S, input.address, tokenKey(S, r.inputToken, native(S))) && sameAddress(D, output.address, tokenKey(D, r.outputToken, native(D))) &&
      input.decimals === r.inputToken.decimals && output.decimals === r.outputToken.decimals;
    if (!matches || !positiveQuote(route.toAmount, route.toAmountMin)) return candidate('lifi', bridge, 'NO_ROUTE', { reason: 'LIFI_QUOTE_MISMATCH' });
    // A tool name is not proof that the certified Router can verify the provider's transaction.
    return candidate('lifi', bridge, 'LIVE_QUOTE', { expectedOutput: units(route.toAmount),
      minimumOutput: units(route.toAmountMin), estimatedDurationSeconds: duration, fees, reason: bridge === 'across' ? 'LIFI_REQUIRES_CERTIFIED_ROUTER_VALIDATION' : 'LIFI_BRIDGE_VERIFIER_NOT_IMPLEMENTED',
      quoteId: typeof route.id === 'string' ? route.id.slice(0, 80) : null });
  });
}

// --- Mayan -------------------------------------------------------------------------------------------------------------
async function discoverMayan(http: UniversalHttp, api: string, r: UniversalQuoteRequest, sdkVersion: string, o: UniversalHttpOptions): Promise<DiscoveryCandidate[]> {
  const S = r.source, D = r.destination;
  if (!S.providers.mayan || !D.providers.mayan) return [candidate('mayan', 'mayan', 'NO_ROUTE', { reason: 'MAYAN_NETWORK_UNSUPPORTED' })];
  // Mayan encodes every native coin (SOL included) as the zero address.
  const token = (t: UniversalToken) => t.kind === 'NATIVE' ? '0x0000000000000000000000000000000000000000' : t.address!;
  const params = new URLSearchParams({ amountIn64: r.amount, fromToken: token(r.inputToken), fromChain: S.providers.mayan, toToken: token(r.outputToken), toChain: D.providers.mayan,
    slippageBps: String(r.slippageBps), gasDrop: '0', swift: 'true', mctp: 'true', fastMctp: 'true', wormhole: 'true', gasless: 'false', onlyDirect: 'false', fullList: 'true', sdkVersion });
  let raw: unknown;
  try { raw = await http.get(`${api}/quote?${params}`, undefined, o); } catch (cause) { return [failed('mayan', 'mayan', cause)]; }
  const refused = providerHttpError(raw);
  // An API version refusal is Mayan's availability to this FloFi build, never a statement about the route.
  if (refused && /SDK_VERSION/i.test(refused.message)) return [candidate('mayan', 'mayan', 'TEMPORARILY_UNAVAILABLE', { reason: 'MAYAN_API_VERSION_REJECTED' })];
  if (refused) { const code = providerRefusalCode('MAYAN', refused); return [candidate('mayan', 'mayan', refusalStatus(code), { reason: code })]; }
  if (!isObject(raw) || !Array.isArray(raw.quotes)) return [candidate('mayan', 'mayan', 'TEMPORARILY_UNAVAILABLE', { reason: 'MAYAN_RESPONSE_INVALID' })];
  const quotes = isObject(raw) && Array.isArray(raw.quotes) ? raw.quotes.filter(isObject).slice(0, 6) : [];
  if (!quotes.length) return [candidate('mayan', 'mayan', 'NO_ROUTE', { reason: 'MAYAN_NO_ROUTE' })];
  return quotes.map(q => {
    const fromToken = isObject(q.fromToken) ? q.fromToken : {}, toToken = isObject(q.toToken) ? q.toToken : {};
    const sameOutput = q.fromChain === S.providers.mayan && q.toChain === D.providers.mayan &&
      sameAddress(S, fromToken.contract, token(r.inputToken)) && sameAddress(D, toToken.contract, token(r.outputToken)) &&
      fromToken.decimals === r.inputToken.decimals && toToken.decimals === r.outputToken.decimals && positiveQuote(q.expectedAmountOutBaseUnits, q.minAmountOutBaseUnits);
    // BUILD-FLOFI-MAYAN-INTEGRATION-001 / MULTICHAIN-COVERAGE-001: Mayan's FAST_MCTP routes the universal router executes (see mayan-provider.ts),
    // each with FloFi's provable minimum (a bridge's floor, an order's on-chain minimum), never Mayan's own figure; any other quote is a comparison.
    let reason = 'MAYAN_ROUTE_NOT_EXECUTABLE';
    // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: a Swift V2 order from Solana, on the order's own on-chain minimum (mayan-swift.ts).
    if (sameOutput && isMayanSwiftQuote(q, r)) {
      try {
        const terms = mayanSwiftTerms(q, r);
        if (terms.minimum >= mayanSlippageBound(terms.expected, r.slippageBps, true, r.outputToken.decimals))
          return candidate('mayan', 'mayan-swift', 'EXECUTABLE', { executableBy: 'UNIVERSAL_ROUTER', expectedOutput: terms.expected.toString(),
            minimumOutput: terms.minimum.toString(), estimatedDurationSeconds: seconds(q.etaSeconds),
            expiresAt: new Date(Math.min(r.nowMs + r.reviewTtlSeconds * 1000, Number(terms.deadline) * 1000)).toISOString(), fees: [] });
        reason = 'MAYAN_MINIMUM_BELOW_SLIPPAGE';
      } catch (cause) { reason = codeOf(cause); }
    } else if (sameOutput && isMayanDirectQuote(q, r)) {
      try {
        // EVM sources: every FAST_MCTP variant (bridge or auction order, with or without a source swap) on its own provable minimum.
        const terms = r.source.ecosystem === 'EVM' || q.hasAuction === true ? mayanEvmTerms(q, r) : { ...mayanDirectTerms(q, r.amount), order: null };
        if (terms.minimum >= mayanSlippageBound(terms.expected, r.slippageBps, terms.order !== null, r.outputToken.decimals))
          return candidate('mayan', terms.order ? 'mayan-fast_mctp-auction' : 'mayan-fast_mctp', 'EXECUTABLE', { executableBy: 'UNIVERSAL_ROUTER', expectedOutput: terms.expected.toString(),
            minimumOutput: terms.minimum.toString(), estimatedDurationSeconds: seconds(q.etaSeconds),
            expiresAt: new Date(Math.min(r.nowMs + r.reviewTtlSeconds * 1000, terms.order ? Number(terms.order.deadline) * 1000 : Infinity)).toISOString(),
            fees: [...terms.redeemFee > 0n ? [{ label: 'Mayan redeem relayer fee', amount: terms.redeemFee.toString(), symbol: 'USDC', decimals: 6, included: true, chainId: D.chain }] : [],
              ...terms.circleMaxFee > 0n ? [{ label: 'Circle fast transfer fee (at most)', amount: terms.circleMaxFee.toString(), symbol: 'USDC', decimals: 6, included: true,
                chainId: D.chain }] : [],
              ...terms.protocolFeeEstimate > 0n ? [{ label: 'Mayan protocol fee (estimate, at most 1%)', amount: terms.protocolFeeEstimate.toString(), symbol: 'USDC', decimals: 6,
                included: true, chainId: D.chain }] : []] });
        reason = 'MAYAN_MINIMUM_BELOW_SLIPPAGE';
      } catch (cause) { reason = codeOf(cause); }
    }
    return candidate('mayan', `mayan-${label(q.type, 'route').toLowerCase()}`, sameOutput ? 'LIVE_QUOTE' : 'NO_ROUTE', {
      expectedOutput: sameOutput ? units(q.expectedAmountOutBaseUnits) : null, minimumOutput: sameOutput ? units(q.minAmountOutBaseUnits) : null, estimatedDurationSeconds: seconds(q.etaSeconds),
      // Mayan prices its relayer and protocol fees into the quoted output; FloFi lists no separate amount it cannot verify.
      reason: sameOutput ? reason : 'MAYAN_OUTPUT_MISMATCH' });
  });
}

// --- Across ------------------------------------------------------------------------------------------------------------
async function discoverAcross(http: UniversalHttp, api: string, r: DiscoveryRequest, owner: string, recipient: string, o: UniversalHttpOptions): Promise<DiscoveryCandidate> {
  const S = r.source, D = r.destination;
  if (S.providers.across === null || D.providers.across === null) return candidate('across', 'across', 'NO_ROUTE', { reason: 'ACROSS_NETWORK_UNSUPPORTED' });
  // Across names native ETH by the chain's wrapped token with exact-input semantics; FloFi asks only for ERC-20 pairs here.
  if (r.inputToken.kind === 'NATIVE' || r.outputToken.kind === 'NATIVE') return candidate('across', 'across', 'SUPPORTED_BY_PROVIDER', { reason: 'ACROSS_NATIVE_NOT_QUOTED' });
  const params = new URLSearchParams({ tradeType: 'exactInput', amount: r.amount, inputToken: r.inputToken.address!, outputToken: r.outputToken.address!,
    originChainId: String(S.providers.across), destinationChainId: String(D.providers.across), depositor: owner, recipient, refundAddress: owner, refundOnOrigin: 'true',
    slippage: String(r.slippageBps / 10_000) });
  let raw: unknown;
  try { raw = await http.get(`${api}/swap/approval?${params}`, undefined, o); } catch (cause) { return failed('across', 'across', cause); }
  const refused = providerHttpError(raw);
  if (refused) { const code = providerRefusalCode('ACROSS', refused); return candidate('across', 'across', refusalStatus(code), { reason: code }); }
  if (!isObject(raw)) return candidate('across', 'across', 'TEMPORARILY_UNAVAILABLE', { reason: 'ACROSS_RESPONSE_INVALID' });
  const input = isObject(raw.inputToken) ? raw.inputToken : {}, output = isObject(raw.outputToken) ? raw.outputToken : {};
  if (raw.inputAmount !== r.amount || input.chainId !== S.providers.across || output.chainId !== D.providers.across ||
    !sameAddress(S, input.address, r.inputToken.address!) || !sameAddress(D, output.address, r.outputToken.address!) ||
    input.decimals !== r.inputToken.decimals || output.decimals !== r.outputToken.decimals) return candidate('across', 'across', 'NO_ROUTE', { reason: 'ACROSS_QUOTE_MISMATCH' });
  if (!positiveQuote(raw.expectedOutputAmount, raw.minOutputAmount)) return candidate('across', 'across', 'TEMPORARILY_UNAVAILABLE', { reason: 'ACROSS_RESPONSE_INVALID' });
  return candidate('across', 'across', 'LIVE_QUOTE', {
    expectedOutput: units(raw.expectedOutputAmount), minimumOutput: units(raw.minOutputAmount), estimatedDurationSeconds: seconds(raw.expectedFillTime),
    reason: 'ACROSS_REQUIRES_CERTIFIED_ROUTER_VALIDATION', quoteId: typeof raw.id === 'string' ? raw.id.slice(0, 80) : null });
}

// --- LayerZero OFT (BUILD-NORA-002) --------------------------------------------------------------------------------------
/**
 * A pair LayerZero does not cover (anything but canonical BRS on a registered route) yields no candidate at all: LayerZero is never listed as a
 * route for an asset it cannot carry. A registered pair FloFi cannot execute (Solana as the source) is stated with its reason. An executable pair is
 * quoted on chain by the same adapter the Review uses (no provider API).
 */
async function discoverLayerZero(adapter: LayerZeroOftAdapter | undefined, r: UniversalQuoteRequest): Promise<DiscoveryCandidate[]> {
  const refusal = layerZeroRequestRefusal(r);
  if (refusal === 'LAYERZERO_ROUTE_NOT_REGISTERED' || refusal === 'LAYERZERO_ASSET_NOT_REGISTERED') return [];
  if (refusal) return [candidate('layerzero', LAYERZERO_PROTOCOL, 'NO_ROUTE', { reason: refusal })];
  if (!adapter) return [candidate('layerzero', LAYERZERO_PROTOCOL, 'TEMPORARILY_UNAVAILABLE', { reason: 'LAYERZERO_NOT_CONFIGURED' })];
  try {
    const route = await adapter.quote(r);
    return [candidate('layerzero', LAYERZERO_PROTOCOL, 'EXECUTABLE', { executableBy: 'UNIVERSAL_ROUTER', expectedOutput: route.expectedOutput, minimumOutput: route.minimumOutput,
      expiresAt: route.quote.expiresAt, estimatedDurationSeconds: route.quote.estimatedDurationSeconds, quoteId: route.quote.id,
      fees: route.fees.map(f => ({ label: f.label, amount: f.amount, symbol: f.symbol, decimals: f.decimals, included: f.included, chainId: f.chainId })) })];
  } catch (cause) {
    const code = codeOf(cause);
    // A contract that no longer matches its verified pins is not a route (never "temporarily" one).
    return [candidate('layerzero', LAYERZERO_PROTOCOL, /^(PUBLIC_RPC_|UNIVERSAL_RPC_)/.test(code) || AVAILABILITY.test(code) ? 'TEMPORARILY_UNAVAILABLE' : 'NO_ROUTE', { reason: code })];
  }
}

const RANK: Readonly<Record<DiscoveryStatus, number>> = { EXECUTABLE: 0, LIVE_QUOTE: 1, SUPPORTED_BY_PROVIDER: 2, BELOW_MINIMUM: 3, ABOVE_MAXIMUM: 4, INSUFFICIENT_LIQUIDITY: 5, TEMPORARILY_UNAVAILABLE: 6, NO_ROUTE: 7, INTERNAL_ERROR: 8 };
const rank = (candidates: readonly DiscoveryCandidate[]) => [...candidates].sort((a, b) => RANK[a.status] - RANK[b.status] ||
  (BigInt(b.minimumOutput ?? '0') > BigInt(a.minimumOutput ?? '0') ? 1 : BigInt(b.minimumOutput ?? '0') < BigInt(a.minimumOutput ?? '0') ? -1 : 0));

/**
 * BUILD-NORA-002: the candidate the automatic choice would take. Normally the first executable universal-router candidate (ranked by guaranteed
 * minimum). When a LayerZero candidate competes with another, the selection ranks by total economic cost, which discovery cannot fully cost (it
 * has no source gas bound for LayerZero and no verified prices): only another candidate that dominates every one (at least the same minimum, at most
 * the same cost outside its quote, LayerZero's counted without its gas) is recommended; otherwise none is (presentation only; the Review decides).
 */
export function discoveryRecommendation(candidates: readonly DiscoveryCandidate[], source: UniversalNetwork, pending: readonly UniversalRoutingProvider[] = []): number {
  const universal = candidates.flatMap((c, index) => c.executableBy === 'UNIVERSAL_ROUTER' ? [{ c, index }] : []);
  const layerZero = universal.some(u => u.c.provider === 'layerzero');
  // A LayerZero route is not recommended while another provider was still answering when the window closed: it was not compared on total cost.
  if (layerZero && pending.some(p => p !== 'layerzero')) return -1;
  if (universal.length < 2 || !layerZero) return universal[0]?.index ?? -1;
  const cost = (c: DiscoveryCandidate) => c.fees.filter(f => !f.included).reduce<bigint | null>((sum, f) =>
    sum === null || f.chainId !== source.chain || f.symbol !== source.native.symbol ? null : sum + BigInt(f.amount), 0n);
  const terms = universal.map(u => ({ ...u, minimum: BigInt(u.c.minimumOutput ?? '0'), native: cost(u.c) }));
  if (terms.some(t => t.native === null)) return -1;
  const best = terms.find(a => a.c.provider !== 'layerzero' && terms.every(b => a.minimum >= b.minimum && a.native! <= b.native!));
  return best ? best.index : -1;
}

/**
 * BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the discovery window. Providers are asked at once; discovery answers at the earliest of
 *  - every provider answered (COMPLETE);
 *  - an executable route FloFi verified (the universal router's Relay route; never a LayerZero route) arrived and `compareMs` passed for the others to compare (PARTIAL);
 *  - `deadlineMs` passed (PARTIAL).
 * A provider still pending then is aborted (request-scoped cancellation) and reported TEMPORARILY_UNAVAILABLE with `<PROVIDER>_DISCOVERY_WINDOW_ELAPSED`,
 * so one hanging provider never hides an executable route or holds a chat tool past its limit. Only the universal router's verified route (Relay)
 * starts the compare window and can be recommended, so closing the window after it never changes the recommendation; if the deadline closes the
 * window while Relay is still pending there is no recommendation and the result is PARTIAL (shown as a provisional comparison). A provider answer
 * that lands after the window is discarded, never merged.
 * Discovery stays read-only; Review re-quotes and re-verifies everything for the owner.
 */
export type DiscoveryWindow = { readonly deadlineMs: number; readonly compareMs: number };
/** UI and estimates: under the cloud flow's 30 s and the estimate's 45 s limits. */
export const DISCOVERY_WINDOW: DiscoveryWindow = Object.freeze({ deadlineMs: 12_000, compareMs: 1_500 });
/** Conversational tools (web chat, channels): under the tool's 8 s limit, so a partial answer arrives instead of a timeout. */
export const CONVERSATIONAL_DISCOVERY_WINDOW: DiscoveryWindow = Object.freeze({ deadlineMs: 5_500, compareMs: 1_000 });
const PROVIDER_CODE: Readonly<Record<UniversalRoutingProvider, string>> = { relay: 'RELAY', lifi: 'LIFI', mayan: 'MAYAN', across: 'ACROSS', layerzero: 'LAYERZERO' };
export type DiscoveryTiming = { readonly provider: UniversalRoutingProvider; readonly durationMs: number | null; readonly settled: boolean };

export function createUniversalDiscovery(config: { readonly http: UniversalHttp; readonly now?: () => Date; readonly reviewTtlSeconds?: number;
  readonly correlationId?: string;
  readonly apis?: { readonly relay?: string; readonly lifi?: string; readonly mayan?: string; readonly across?: string };
  readonly keys?: { readonly relay?: string; readonly lifi?: string };
  /** BUILD-NORA-002: LayerZero OFT quotes (on chain, public mainnet only); absent: a registered BRS pair is stated as temporarily unavailable. */
  readonly layerzero?: LayerZeroOftAdapter;
  readonly window?: DiscoveryWindow; readonly clock?: () => number }) {
  const now = config.now ?? (() => new Date()), P = UNIVERSAL_ROUTER_DEPLOYMENT.providers, clock = config.clock ?? (() => performance.now());
  const apis = { relay: config.apis?.relay ?? RELAY_API, lifi: config.apis?.lifi ?? P.lifi.api, mayan: config.apis?.mayan ?? P.mayan.api, across: config.apis?.across ?? P.across.api };
  const window = config.window ?? DISCOVERY_WINDOW;
  if (!(window.deadlineMs > 0 && window.compareMs >= 0 && window.compareMs <= window.deadlineMs)) throw new Error('UNIVERSAL_DISCOVERY_WINDOW_INVALID');
  return {
    async discover(r: DiscoveryRequest, providers: readonly UniversalRoutingProvider[] = ['relay', 'lifi', 'mayan', 'across', 'layerzero'], options: { readonly signal?: AbortSignal } = {}): Promise<DiscoveryResult> {
      const subject = (n: UniversalNetwork) => n.ecosystem === 'EVM' ? QUOTE_SUBJECTS.EVM : n.ecosystem === 'BITCOIN' ? QUOTE_SUBJECTS.BITCOIN : QUOTE_SUBJECTS.SOLANA;
      const owner = r.owner ?? subject(r.source), recipient = r.recipient ?? subject(r.destination);
      const relayRequest: UniversalQuoteRequest = { source: r.source, destination: r.destination, inputToken: r.inputToken, outputToken: r.outputToken, amount: r.amount, owner,
        recipient, slippageBps: r.slippageBps, nowMs: now().getTime(), reviewTtlSeconds: config.reviewTtlSeconds ?? UNIVERSAL_ROUTER_DEPLOYMENT.reviewTtlSeconds,
        inputTokenProgram: r.inputTokenProgram ?? (r.source.ecosystem === 'SOLANA' && r.inputToken.kind === 'TOKEN' ? 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' : null) };
      const relayHeaders = config.keys?.relay ? { 'x-api-key': config.keys.relay } : undefined, lifiHeaders = config.keys?.lifi ? { 'x-lifi-api-key': config.keys.lifi } : undefined;
      // One controller per discovery: the window closing (or the caller cancelling) aborts every request still in flight.
      if (options.signal?.aborted) throw new Error('UNIVERSAL_DISCOVERY_CANCELLED');
      const controller = new AbortController(), o: UniversalHttpOptions = { signal: controller.signal };
      let settleOnAbort: () => void = () => undefined;
      const cancel = () => { controller.abort(); settleOnAbort(); };
      options.signal?.addEventListener('abort', cancel, { once: true });
      const started = clock(), answers = new Map<UniversalRoutingProvider, DiscoveryCandidate[]>(), durations = new Map<UniversalRoutingProvider, number>();
      let firstExecutableMs: number | null = null, settle: () => void = () => undefined, compareTimer: ReturnType<typeof setTimeout> | undefined;
      const closed = new Promise<void>(resolve => { settle = resolve; });
      settleOnAbort = () => settle();
      const deadline = setTimeout(() => settle(), window.deadlineMs);
      const ask = (p: UniversalRoutingProvider): Promise<DiscoveryCandidate[]> => p === 'relay' ? discoverRelay(config.http, apis.relay, relayRequest, relayHeaders, o, r.recommendSlippage === true).then(c => [c])
        : p === 'layerzero' ? discoverLayerZero(config.layerzero, relayRequest)
        : p === 'lifi' ? discoverLifi(config.http, apis.lifi, r, owner, recipient, lifiHeaders, o) : p === 'mayan' ? discoverMayan(config.http, apis.mayan, relayRequest, P.mayan.sdkVersion, o)
          : discoverAcross(config.http, apis.across, r, owner, recipient, o).then(c => [c]);
      let open = true;
      const tasks = providers.map(p => ask(p).catch(cause => [failed(p, p, cause)]).then(found => {
        if (!open) return; // late: the window already closed; never merged into a delivered result
        answers.set(p, found); durations.set(p, Math.round(clock() - started));
        // Only a route the universal router verified (the one `recommended` can name) starts the compare window. BUILD-NORA-002: never a LayerZero route,
        // which is recommended only after every other provider answered (or the deadline passed), so it is never named beside a route cut off by the window.
        if (firstExecutableMs === null && found.some(c => c.status === 'EXECUTABLE' && c.executableBy === 'UNIVERSAL_ROUTER' && c.provider !== 'layerzero')) {
          firstExecutableMs = Math.round(clock() - started);
          compareTimer = setTimeout(() => settle(), window.compareMs);
        }
        if (answers.size === providers.length) settle();
      }));
      await Promise.race([closed, Promise.all(tasks)]);
      open = false;
      clearTimeout(deadline); clearTimeout(compareTimer);
      options.signal?.removeEventListener('abort', cancel);
      const pending = providers.filter(p => !answers.has(p));
      if (pending.length) controller.abort();
      if (options.signal?.aborted) throw new Error('UNIVERSAL_DISCOVERY_CANCELLED');
      // Ordered by the caller's provider order before ranking, so equal ranks keep the deterministic provider order.
      const observedAt = now();
      const candidates = rank(providers.flatMap(p => answers.get(p) ?? [candidate(p, p, 'TEMPORARILY_UNAVAILABLE', { reason: `${PROVIDER_CODE[p]}_DISCOVERY_WINDOW_ELAPSED` })])
        .map(c => c.status === 'EXECUTABLE' && (!c.expiresAt || !(Date.parse(c.expiresAt) > observedAt.getTime()))
          ? candidate(c.provider, c.bridge, 'TEMPORARILY_UNAVAILABLE', { reason: 'UNIVERSAL_QUOTE_EXPIRED' }) : c));
      const totalMs = Math.round(clock() - started);
      const log = createLogger({ service: 'flofi-quotes' });
      for (const c of candidates) log.info('quote.provider_result', {
        correlation_id: config.correlationId, source_chain: r.source.chain, destination_chain: r.destination.chain,
        provider: c.provider, status: c.status, code: c.reason });
      // One line per discovery carries the timings: each asked provider's answer time once (a provider returning many routes is still one
      // sample), and the providers still pending when the window closed (a timeout is never dropped from the latency picture).
      log.info('quote.discovery_window', { correlation_id: config.correlationId, source_chain: r.source.chain, destination_chain: r.destination.chain,
        completeness: pending.length ? 'PARTIAL' : 'COMPLETE', asked_providers: providers.join(','), pending_providers: pending.join(','),
        ...Object.fromEntries(providers.map(p => [`answer_ms_${p}`, durations.get(p) ?? null])),
        first_executable_ms: firstExecutableMs, window_deadline_ms: window.deadlineMs, duration_ms: totalMs });
      // The automatic choice is the universal router's best guaranteed minimum (the certified Router pairs are chosen on their own flow).
      // BUILD-NORA-002: beside a LayerZero route (a messaging fee outside its quote), the selection ranks by total cost (route-economics.ts).
      const recommended = discoveryRecommendation(candidates, r.source, pending);
      const status = candidates.length ? candidates[0]!.status : 'NO_ROUTE';
      return { format: 'flofi.universal-discovery.v1', sourceChain: r.source.chain, destinationChain: r.destination.chain, inputToken: r.inputToken, outputToken: r.outputToken,
        amount: r.amount, observedAt: observedAt.toISOString(), quoteSubjects: r.owner && r.recipient ? 'OWNER' : 'PUBLIC_QUOTE_SUBJECT', candidates,
        recommended: recommended >= 0 ? recommended : null, status,
        completeness: pending.length ? 'PARTIAL' : 'COMPLETE', pendingProviders: pending,
        timing: { firstExecutableMs, totalMs, providers: providers.map(p => ({ provider: p, durationMs: durations.get(p) ?? null, settled: answers.has(p) })) } };
    },
  };
}
export type UniversalDiscovery = ReturnType<typeof createUniversalDiscovery>;
export { UNIVERSAL_NETWORKS, relayCurrency };
