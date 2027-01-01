// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: which existing flow previews a strategy, and the allowlisted view of its result.
 *
 * The preview is the flow's unchanged simulation (`backend/preview.ts`). Its record contains executable material — calldata,
 * unsigned transactions, nonces, the ephemeral run id and the Review commitment — none of which may reach an MCP client: a
 * model holding calldata could route around Review and the owner's wallet. The view is therefore built only from explicit
 * per-flow fact allowlists plus the canonical Simulation Bundle, Authorization Policy and Strategy Manifest validated against
 * their schemas (which carry hashes and 4-byte selectors, never payloads). `assertSafeOutput` is the last line: any key or
 * value shaped like a transaction, calldata, signature or key fails the call closed.
 */
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { ETHEREUM_ROUTER_NETWORKS } from '@defi-workflow-engine/action-registry';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import type { FlowName } from '../../backend/flows.ts';
import { catalogNetworkOfChain } from '../server/catalog-networks.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { isBitcoinOriginBridge, isBitcoinPayment, type StrategySpec } from '../engine/strategy-spec';
import { isUniversalBridgeSpec } from '../engine/strategy-engine';
import { UNIVERSAL_NETWORKS, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Supply / Borrow / Repay / Withdraw strategy on a Solana network previews on its own protocol's flow
 * (strategy protocol `kamino` → `kamino-lending`, `jupiter-lend` → `jupiter-lend`), never on an Aave flow. A Solana lending protocol named on
 * any other network is refused (never silently previewed on that network's Aave flow). Null for every other network.
 */
export function solanaLendingPreviewPlan(spec: StrategySpec): PreviewPlan | { readonly code: string } | null {
  const { network, protocol } = spec as { readonly network?: unknown; readonly protocol?: unknown };
  const solanaProtocol = protocol === 'kamino' || protocol === 'jupiter-lend';
  if (typeof network !== 'string' || !network.startsWith('solana')) return solanaProtocol ? { code: 'SOLANA_LENDING_NETWORK_UNSUPPORTED' } : null;
  if (network !== 'solana') return { code: 'SOLANA_LENDING_NETWORK_UNSUPPORTED' };
  if (protocol === 'kamino') return { flow: 'kamino-lending', subject: 'SOLANA' };
  if (protocol === 'jupiter-lend') return { flow: 'jupiter-lend', subject: 'SOLANA' };
  return { code: 'SOLANA_LENDING_PROTOCOL_REQUIRED' };
}
export type PreviewPlan = { readonly flow: FlowName; readonly subject: 'EVM' | 'SOLANA' | 'NONE';
  /** A bridge simulation without an explicit recipient needs the destination ecosystem's wallet. */
  readonly destinationSubject?: 'EVM' | 'SOLANA' };
/** The flow that previews a strategy, or the reason MCP cannot preview it. */
export function previewPlan(spec: StrategySpec): PreviewPlan | { readonly code: string } {
  switch (spec.action) {
    case 'bridge': {
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion is quoted and simulated only for the owner's own proven Bitcoin wallet (its
      // UTXOs, change, network fee and Relay's order for that address): it has no wallet-independent preview. A surface that holds the account's own
      // linked UniSat wallet previews it with `simulateBitcoinOriginPreview` (platform/preview.ts); every other caller gets this refusal.
      if (isBitcoinOriginBridge(spec)) return { code: 'SIMULATION_REQUIRES_OWNER_BROWSER' };
      // BUILD-CROSSCHAIN-UNIVERSAL-001: every non-certified mainnet bridge previews on the universal router's own simulation.
      if (isUniversalBridgeSpec(spec)) {
        const source = UNIVERSAL_NETWORKS[spec.sourceNetwork as UniversalNetworkKey], destination = UNIVERSAL_NETWORKS[spec.destinationNetwork as UniversalNetworkKey];
        return { flow: 'crosschain-universal', subject: source.ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM',
          ...source.ecosystem !== destination.ecosystem && spec.recipient === undefined ? { destinationSubject: destination.ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM' } : {} };
      }
      const ethereumRoute = ETHEREUM_ROUTER_NETWORKS.find(route => {
        const [source, destination] = route.split('-to-');
        const key = (network: string) => network === 'arbitrum-one' ? 'arbitrum' : network;
        return source === key(spec.sourceNetwork) && destination === key(spec.destinationNetwork);
      });
      if (ethereumRoute) return { flow: `crosschain-router-${ethereumRoute}`, subject: 'EVM' };
      // BUILD-RH-002: each Robinhood Chain route is its own router flow; BUILD-BASE-001 so is Arbitrum One → Base.
      const robinhood = { 'base>robinhood': 'crosschain-router-base-to-robinhood', 'robinhood>base': 'crosschain-router-robinhood-to-base',
        'arbitrum-one>robinhood': 'crosschain-router-arbitrum-to-robinhood', 'robinhood>arbitrum-one': 'crosschain-router-robinhood-to-arbitrum',
        'arbitrum-one>base': 'crosschain-router-arbitrum-to-base' } as const;
      const route = robinhood[`${spec.sourceNetwork}>${spec.destinationNetwork}` as keyof typeof robinhood];
      return { flow: route ?? (spec.sourceNetwork === 'base' ? 'crosschain-router' : 'crosschain-router-testnet'), subject: 'EVM' };
    }
    // BUILD-SOLANA-TRANSFER-UX-001: a Solana transfer previews against the sender's public balances (the simulation subject); FloFi re-simulates
    // with the actual signing wallet before any Review. EVM transfers bind the connected owner, so they still need the owner's browser.
    case 'transfer': return spec.network === 'solana' ? { flow: 'solana-transfer', subject: 'SOLANA' } : spec.network === 'solana-devnet'
      ? { flow: 'solana-devnet-transfer', subject: 'SOLANA' } : { code: 'SIMULATION_REQUIRES_OWNER_BROWSER' };
    case 'swap':
      // BUILD-BASE-001: Base mainnet swaps (the USDC ⇄ WETH reference pair included) quote on the Base catalog-network swap flow.
      { const network = catalogNetworkOfChain(networkIdentity(spec.network)?.chain);
        if (network) return { flow: network.flows.swap, subject: 'NONE' }; }
      if (spec.network === 'solana') return { flow: 'jupiter-swap', subject: 'SOLANA' };
      if (spec.network === 'solana-devnet') return { flow: 'solana-devnet-swap', subject: 'SOLANA' };
      return { flow: 'base-sepolia-swap', subject: 'NONE' };
    case 'supply': case 'borrow': case 'repay': case 'withdraw':
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana lending is decided before the Aave flows (and their 'aave-supply' fallback) are considered.
      return solanaLendingPreviewPlan(spec) ?? { flow: catalogNetworkOfChain(networkIdentity(spec.network)?.chain)?.flows.lending ?? 'aave-supply', subject: 'EVM' };
    // Orca and Meteora positions need a one-time key generated in the owner's browser; there is nothing to preview without it.
    case 'add_liquidity': return spec.network === 'solana-devnet' || spec.network === 'solana' ? { code: 'SIMULATION_REQUIRES_OWNER_BROWSER' }
      : { flow: spec.network === 'robinhood' ? 'robinhood-liquidity' : catalogNetworkOfChain(networkIdentity(spec.network)?.chain)?.flows.liquidity ?? 'uniswap-liquidity', subject: 'EVM' };
    case 'lending_composition': return { flow: 'lending-composition', subject: 'EVM' };
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment is simulated only as the one atomic batch of the owner's own wallet (every payment,
    // its fees and the owner's balances together), which the owner's FloFi signing surface prepares; MCP cannot preview it without that wallet.
    case 'batch_payment': return { code: 'SIMULATION_REQUIRES_OWNER_BROWSER' };
  }
}
/** The flow enablement that governs a strategy even when MCP cannot preview it (for capability reporting). */
export function strategyFlow(spec: StrategySpec): FlowName | null {
  const plan = previewPlan(spec);
  if ('flow' in plan) return plan.flow;
  // UTXOs, change and fees are simulated only in the proven user's Bitcoin wallet flow (BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin
  // conversion too: its `btcx-` run is a method of that flow).
  if (isBitcoinPayment(spec) || isBitcoinOriginBridge(spec)) return 'bitcoin-transfer';
  return spec.action === 'add_liquidity' ? spec.network === 'solana' ? spec.protocol === 'meteora-dlmm' ? 'meteora-liquidity-mainnet' : 'orca-liquidity-mainnet' : 'orca-liquidity' : spec.action === 'transfer'
    ? spec.network === 'ethereum-sepolia' || spec.network === 'robinhood-testnet' ? 'robinhood-transfer'
      : catalogNetworkOfChain(networkIdentity(spec.network)?.chain)?.flows.transfer ?? null : null;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (): never => { throw new Error('MCP_SIMULATION_PROJECTION_FAILED'); };
const obj = (value: unknown): Record<string, unknown> => isObject(value) ? value : fail();
/** Copies exactly `keys` whose values are scalars (or null); anything else is dropped, never copied by reference. */
function pick(value: unknown, keys: readonly string[]): Record<string, Json> {
  const source = obj(value), out: Record<string, Json> = {};
  for (const key of keys) {
    const v = source[key];
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[key] = v;
  }
  return out;
}
/** One scalar (string, finite number or boolean) copied as is; anything else is null. */
const scalar = (value: unknown): Json => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? value : null;
const list = (value: unknown, keys: readonly string[]): Record<string, Json>[] => Array.isArray(value) ? value.slice(0, 64).map(item => pick(item, keys)) : [];
const hash = (kind: 'simulation-bundle' | 'authorization-policy' | 'strategy-manifest', value: unknown) =>
  hashArtifactBytes(kind, new TextEncoder().encode(JSON.stringify(value)));

/** The canonical artifacts of a review, each re-validated against its schema; absent or invalid ones are omitted, never repaired. */
function canonicalArtifacts(source: unknown): Record<string, Json> | null {
  if (!isObject(source)) return null;
  const out: Record<string, Json> = {};
  for (const [field, kind, name] of [['simulation', 'simulation-bundle', 'simulationBundle'], ['policy', 'authorization-policy', 'authorizationPolicy'],
    ['manifest', 'strategy-manifest', 'strategyManifest']] as const) {
    try { const artifact = validateArtifact(kind, source[field]); out[name] = { hash: hash(kind, artifact), artifact: JSON.parse(JSON.stringify(artifact)) as Json }; }
    catch { /* not produced by this flow */ }
  }
  return Object.keys(out).length ? out : null;
}

/** A Solana lending position (Kamino obligation, Jupiter Lend vault position or Earn shares) as allowlisted scalars, in protocol-native terms. */
function lendingPositionView(value: unknown): Record<string, Json> {
  const v = obj(value), token = ['mint', 'symbol', 'decimals', 'amount'];
  if (v.model === 'KAMINO_OBLIGATION') return { ...pick(v, ['model', 'obligation', 'exists', 'lendingMarket', 'tag', 'elevationGroup', 'depositedValueUsd', 'debtValueUsd',
    'adjustedDebtValueUsd', 'borrowLimitUsd', 'liquidationLimitUsd', 'ltvBps', 'maxLtvBps', 'liquidationLtvBps', 'slot', 'source']),
    deposits: list(v.deposits, [...token, 'reserve', 'collateralAmount', 'valueUsd']), borrows: list(v.borrows, [...token, 'reserve', 'valueUsd']) };
  if (v.model === 'JUPITER_VAULT') return { ...pick(v, ['model', 'vaultId', 'position', 'nftId', 'positionMint', 'exists', 'oraclePrice', 'debtRatioBps', 'collateralFactorBps',
    'liquidationThresholdBps', 'liquidationMaxLimitBps', 'slot', 'source']), collateral: pick(v.collateral, token), debt: pick(v.debt, token) };
  if (v.model === 'JUPITER_EARN') return { ...pick(v, ['model', 'fTokenMint', 'shareAccount', 'shares', 'exchangePrice', 'slot', 'source']), underlying: pick(v.underlying, token) };
  return fail();
}
export type SimulationView = { readonly kind: string; readonly provenance: string; readonly observedAt: string | null; readonly expiresAt: string | null;
  readonly facts: Record<string, Json>; readonly canonicalArtifacts: Record<string, Json> | null };
/** Only economic facts from the dedicated market preview. It has no subject address or executable artifacts. */
export function projectJupiterMarketQuote(value: unknown): SimulationView {
  const q = obj(value);
  if (q.format !== 'flofi.jupiter-quote-preview.v1' || typeof q.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(q.expiresAt)) || typeof q.expectedOut !== 'string' || !/^[0-9]+$/.test(q.expectedOut)) return fail();
  if (Date.parse(q.expiresAt) <= Date.now()) throw new Error('JUPITER_QUOTE_STALE');
  return { kind: 'MARKET_QUOTE', provenance: q.provenance === 'MOCKED' || q.provenance === 'PUBLIC_MAINNET' ? q.provenance : 'UNSPECIFIED',
    observedAt: typeof q.observedAt === 'string' ? q.observedAt : null, expiresAt: q.expiresAt,
    facts: { ...pick(q, ['amount', 'expectedOut', 'minimumOut', 'slippageBps']), inputToken: pick(q.input, ['mint', 'decimals', 'symbol']),
      outputToken: pick(q.output, ['mint', 'decimals', 'symbol']) }, canonicalArtifacts: null };
}
/** What a Bitcoin-origin preview was asked for: its result must be exactly that request's Simulate. */
export type BitcoinOriginQuoteRequest = { readonly account: string; readonly owner: string; readonly destinationChain: string; readonly amountSats: string;
  readonly recipient: string };
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): the allowlisted view of a Bitcoin-origin preview (the `bitcoin-transfer` flow's `bridgeSimulate` on per-call
 * storage): Relay's live quote for the account's own linked UniSat address and the Bitcoin network fee of FloFi's deposit for it. Never Relay's route or
 * PSBTs, the deposit's transaction id or order marker, a Review commitment, or the wallet's balances (spendable, remaining). The record must be the
 * unauthorized, unsubmitted Simulate of exactly `expected` (account, source wallet, destination, amount and recipient); anything else fails closed.
 */
export function projectBitcoinOriginQuote(value: unknown, expected: BitcoinOriginQuoteRequest): SimulationView {
  const record = obj(value), review = obj(record.review), route = obj(review.route), quote = obj(route.quote), deposit = obj(review.deposit);
  const destination = obj(review.destination), fee = obj(review.flofiFee);
  const sameRecipient = typeof review.recipient === 'string' && (expected.recipient.startsWith('0x')
    ? review.recipient.toLowerCase() === expected.recipient.toLowerCase() : review.recipient === expected.recipient);
  if (record.format !== 'flofi.bitcoin-bridge-run.v1' || review.format !== 'flofi.bitcoin-bridge-review.v1' || record.account !== expected.account
      || review.owner !== expected.owner || review.refundTo !== expected.owner || destination.chainId !== expected.destinationChain || review.amountSats !== expected.amountSats
      || !sameRecipient || record.status !== 'REVIEW_READY' || record.verdict !== 'PENDING' || record.authorization !== null || record.submittedAt !== null
      || (record.provenance !== 'PUBLIC_MAINNET' && record.provenance !== 'MOCKED') || route.provider !== 'relay' || route.inputAmount !== expected.amountSats) return fail();
  return { kind: 'BITCOIN_ORIGIN_ROUTE', provenance: String(record.provenance), observedAt: typeof quote.quotedAt === 'string' ? quote.quotedAt : String(record.createdAt),
    expiresAt: String(review.expiresAt),
    facts: { sourceWallet: 'LINKED_BITCOIN_WALLET', recipient: String(review.recipient), refundTo: 'OWNER_BITCOIN_WALLET', destination: pick(destination, ['chainId', 'key', 'name']),
      quote: { provider: 'relay', inputAmount: expected.amountSats, inputToken: pick(route.inputToken, ['chainId', 'kind', 'address', 'decimals', 'symbol']),
        outputToken: pick(review.output, ['chainId', 'kind', 'address', 'decimals', 'symbol']), ...pick(review, ['expectedOutput', 'minimumOutput', 'slippageBps',
          'estimatedDurationSeconds']), ...pick(quote, ['quotedAt', 'expiresAt']) },
      routeCommitment: String(review.routeCommitment),
      // The receipt's names (platform/bitcoin-bridge-receipt.ts): FloFi's deposit fee at this fee rate, and the amount plus that fee.
      fees: { bitcoinNetworkFeeSats: scalar(deposit.networkFeeSats), feeRateSatPerVbyte: scalar(deposit.feeRateSatPerVbyte), totalDebitSats: scalar(deposit.debitSats),
        provider: list(review.providerFees, ['kind', 'label', 'chainId', 'symbol', 'decimals', 'amount', 'included']) },
      feePolicy: { ...pick(fee, ['rateBps', 'basis', 'collection']) },
      deadlines: { reviewExpiresAt: String(review.expiresAt), ...typeof quote.expiresAt === 'string' ? { quoteExpiresAt: quote.expiresAt } : {} } },
    canonicalArtifacts: null };
}
/** The allowlisted view of a flow's preview result. Throws `MCP_SIMULATION_PROJECTION_FAILED` on an unexpected shape. */
export function projectSimulation(flow: FlowName, value: unknown): SimulationView {
  const record = obj(value);
  switch (flow) {
    case 'crosschain-router': case 'crosschain-router-testnet': case 'crosschain-router-base-to-robinhood': case 'crosschain-router-robinhood-to-base':
    case 'crosschain-router-arbitrum-to-robinhood': case 'crosschain-router-robinhood-to-arbitrum': case 'crosschain-router-arbitrum-to-base':
    case 'crosschain-router-ethereum-to-base': case 'crosschain-router-base-to-ethereum':
    case 'crosschain-router-ethereum-to-arbitrum': case 'crosschain-router-arbitrum-to-ethereum':
    case 'crosschain-router-ethereum-to-robinhood': case 'crosschain-router-robinhood-to-ethereum': {
      const r = obj(record.review), quote = obj(r.quote), route = obj(r.route), simulation = obj(r.simulation);
      return { kind: 'CROSS_CHAIN_ROUTE', provenance: String(record.provenance), observedAt: String(r.observedAt), expiresAt: String(r.expiresAt),
        facts: { recipient: String(r.recipient), recipientKind: String(r.recipientKind),
          quote: { ...pick(quote, ['provider', 'expectedOutput', 'minimumOutput', 'feeTotal', 'estimatedDurationSeconds', 'quotedAt', 'expiresAt']),
            inputAmount: String(route.inputAmount), inputToken: pick(route.inputToken, ['chainId', 'address', 'decimals', 'symbol']),
            outputToken: pick(route.outputToken, ['chainId', 'address', 'decimals', 'symbol']) },
          providersConsidered: list(obj(r.selection).considered, ['provider', 'outcome', 'code', 'minimumOutput', 'feeTotal']),
          transactionSimulation: { ...pick(simulation, ['provenance', 'method', 'chainId', 'block', 'ownerDebit']),
            calls: list(simulation.calls, ['purpose', 'gasUsed']), notSimulated: Array.isArray(simulation.notSimulated) ? simulation.notSimulated.map(String) : [] },
          approvals: list(r.approvals, ['token', 'spender', 'amount', 'currentAllowance', 'required']),
          fees: pick(r.fees, ['maxFeePerGas', 'maxPriorityFeePerGas', 'gasLimitTotal', 'executionFeeUpperBoundWei', 'l1FeeUpperBoundWei', 'totalUpperBoundWei']),
          deadlines: pick(r.deadlines, ['reviewExpiresAt', 'quoteExpiresAt', 'depositMustLandBy', 'fillDeadline']) },
        canonicalArtifacts: canonicalArtifacts(r.artifacts) };
    }
    case 'crosschain-universal': {
      const r = obj(record.review), route = obj(r.route), source = obj(r.source), simulation = obj(source.simulation), quote = obj(route.quote);
      return { kind: 'CROSS_CHAIN_ROUTE', provenance: String(record.provenance), observedAt: String(r.observedAt), expiresAt: String(r.expiresAt),
        facts: { recipient: String(r.recipient), recipientKind: String(r.recipientKind),
          quote: { provider: String(route.provider), protocol: String(route.protocol), expectedOutput: String(route.expectedOutput), minimumOutput: String(route.minimumOutput),
            estimatedDurationSeconds: Number(quote.estimatedDurationSeconds), quotedAt: String(quote.quotedAt), expiresAt: String(quote.expiresAt),
            inputAmount: String(route.inputAmount), inputToken: pick(route.inputToken, ['chainId', 'kind', 'address', 'decimals', 'symbol']),
            outputToken: pick(route.outputToken, ['chainId', 'kind', 'address', 'decimals', 'symbol']) },
          providerFees: list(route.fees, ['kind', 'label', 'chainId', 'symbol', 'decimals', 'amount', 'included']),
          providersConsidered: list(obj(r.selection).considered, ['provider', 'outcome', 'code', 'expectedOutput', 'minimumOutput']),
          transactionSimulation: { ...pick(simulation, ['provenance', 'method', 'block', 'slot', 'ownerDebit', 'unitsConsumed']), ecosystem: String(source.ecosystem),
            calls: list(simulation.calls, ['purpose', 'gasUsed']), notSimulated: Array.isArray(simulation.notSimulated) ? simulation.notSimulated.map(String) : [] },
          approvals: list(source.approvals, ['token', 'spender', 'amount', 'currentAllowance', 'required']),
          feePolicy: pick(r.feePolicy, ['flofiFee', 'flofiFeeRateBps', 'flofiFeeBasis', 'flofiFeeCollection', 'networkFeeUpperBound', 'networkFeeSymbol', 'networkFeeDecimals']),
          authorizations: pick(r.authorizations, ['sourceSignatures', 'destinationAuthorization']),
          deadlines: pick(r.deadlines, ['reviewExpiresAt', 'quoteExpiresAt', 'orderDeadline']) },
        canonicalArtifacts: canonicalArtifacts(r.artifacts) };
    }
    case 'aave-supply': case 'base-aave': case 'arbitrum-aave': case 'ethereum-aave': case 'avalanche-aave': {
      const r = obj(record.review), operation = r.withdraw ? 'WITHDRAW' : r.repay ? 'REPAY' : r.borrow ? 'BORROW' : 'SUPPLY';
      return { kind: 'AAVE_V3', provenance: String(record.provenance), observedAt: String(obj(r.state).observedAt), expiresAt: String(r.expiresAt),
        facts: { operation, ...pick(r, ['chain', 'pool', 'asset', 'aToken', 'amount', 'beneficiary', 'approvalRequired', 'allowance', 'gasPrice']),
          gasLimits: Array.isArray(r.gasLimits) ? r.gasLimits.map(String) : [],
          state: pick(r.state, ['block', 'balance', 'nativeBalance', 'position', 'allowance']),
          projected: pick(r.withdraw ?? r.repay ?? r.borrow ?? {}, ['expectedPostHealthFactor', 'debtAfter', 'debtAfterBase', 'collateralAfter', 'walletAfter']) },
        canonicalArtifacts: canonicalArtifacts(r) };
    }
    case 'base-sepolia-swap': case 'robinhood-swap': case 'base-swap': case 'arbitrum-swap': case 'ethereum-swap': case 'avalanche-swap': {
      const q = obj(record.quote);
      // BUILD-RH-002: a catalog-network quote (Robinhood Chain, BUILD-BASE-001 Base) carries its own provenance (PUBLIC_MAINNET or MOCKED) and decimals;
      // Robinhood Chain quotes also carry the Stock Token multipliers.
      return { kind: 'SWAP_QUOTE', provenance: flow === 'base-sepolia-swap' ? 'PUBLIC_TESTNET' : String(q.provenance), observedAt: String(q.observedAt), expiresAt: String(q.expiresAt),
        facts: { ...pick(q, ['chainId', 'inputToken', 'outputToken', 'inputSymbol', 'outputSymbol', 'amountIn', 'expectedOut', 'minimumOut', 'slippageBps', 'pool', 'fee',
          'blockNumber', 'estimatedGas', 'inputDecimals', 'outputDecimals',
          // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: which side is the network's native ETH (its token is the EIP-7528 marker, never WETH9), or a WETH9 wrap/unwrap.
          'native', 'conversion']),
          ...flow === 'robinhood-swap' ? { stocks: list(q.stocks, ['side', 'symbol', 'officialId', 'multiplierWad', 'scheduledMultiplierWad', 'scheduledEffectiveAt']) } : {} },
        canonicalArtifacts: null };
    }
    case 'uniswap-liquidity': case 'robinhood-liquidity': case 'base-liquidity': case 'arbitrum-liquidity': case 'ethereum-liquidity': {
      const r = obj(record.review);
      return { kind: 'CONCENTRATED_LIQUIDITY', provenance: String(record.provenance), observedAt: String(r.observedAt), expiresAt: String(r.expiresAt),
        facts: { ...pick(r, ['network', 'chainId', 'recipient', 'deadline']), pool: pick(r.pool, ['fee', 'tickSpacing', 'tick', 'price']),
          range: pick(r.range, ['tickLower', 'tickUpper', 'lowerPrice', 'upperPrice', 'state', 'description']),
          intent: pick(r.intent, ['amount0Max', 'amount1Max', 'slippageBps']), expected: pick(r.expected, ['liquidity', 'amount0', 'amount1']),
          minimums: pick(r.minimums, ['amount0Min', 'amount1Min']), balances: pick(r.balances, ['token0', 'token1', 'native']),
          approvals: list(r.approvals, ['step', 'token', 'symbol', 'spender', 'amount', 'currentAllowance', 'required']),
          fees: pick(r.fees, ['maxFeePerGas', 'maxPriorityFeePerGas', 'gasLimitTotal', 'executionFeeUpperBoundWei', 'l1FeeUpperBoundWei', 'totalUpperBoundWei']) },
        canonicalArtifacts: null };
    }
    case 'jupiter-swap': case 'solana-devnet-swap': {
      const r = obj(record.review), simulation = obj(r.simulationResult);
      return { kind: 'SOLANA_SWAP', provenance: String(record.provenance), observedAt: String(obj(r.quote).fetchedAt), expiresAt: String(r.expiresAt),
        facts: { ...pick(r, ['chain', 'cluster', 'amount', 'slippageBps', 'estimatedFeeLamports']), inputToken: pick(r.input, ['symbol', 'mint', 'decimals']),
          outputToken: pick(r.output, ['symbol', 'mint', 'decimals']), quote: pick(r.quote, ['inAmount', 'outAmount', 'otherAmountThreshold', 'priceImpactPct', 'slippageBps', 'fetchedAt']),
          simulation: pick(simulation, ['slot', 'unitsConsumed', 'inputSpent', 'outputReceived', 'accountCreationLamports', 'feeLamports']) },
        canonicalArtifacts: canonicalArtifacts(r) };
    }
    case 'solana-transfer': case 'solana-devnet-transfer': {
      const r = obj(record.review), simulation = obj(r.simulationResult);
      return { kind: 'SOLANA_TRANSFER', provenance: String(record.provenance), observedAt: String(obj(obj(r.simulation).freshness).observedAt), expiresAt: String(r.expiresAt),
        facts: { ...pick(r, ['chain', 'cluster', 'network', 'owner', 'recipient', 'amount', 'estimatedFeeLamports', 'accountCreationLamports', 'maximumAccountCreationLamports', 'maximumNetworkCostLamports']),
          asset: pick(r.asset, ['symbol', 'mint', 'decimals', 'program', 'verified']),
          token: r.token ? { ...pick(r.token, ['program', 'mint', 'decimals', 'createDestination', 'sourceAmount', 'destinationAmount']),
            extensions: Array.isArray(obj(r.token).extensions) ? (obj(r.token).extensions as unknown[]).map(Number).slice(0, 32) : [] } : null,
          simulation: pick(simulation, ['slot', 'unitsConsumed', 'ownerLamportsBefore', 'ownerLamportsAfter', 'recipientLamportsBefore', 'recipientLamportsAfter',
            'sourceAmountBefore', 'sourceAmountAfter', 'destinationAmountBefore', 'destinationAmountAfter', 'accountCreationLamports', 'feeLamports']) },
        canonicalArtifacts: canonicalArtifacts(r) };
    }
    case 'kamino-lending': case 'jupiter-lend': {
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: protocol-native facts only (no health factor is derived); no message, transaction or commitment.
      const r = obj(record.review), simulation = obj(r.simulationResult);
      return { kind: 'SOLANA_LENDING', provenance: String(record.provenance), observedAt: String(obj(obj(r.simulation).freshness).observedAt), expiresAt: String(r.expiresAt),
        facts: { ...pick(r, ['chain', 'cluster', 'network', 'protocol', 'providerLabel', 'product', 'marketId', 'market', 'marketLabel', 'operation', 'mode', 'owner', 'amount',
          'simulatedAmount', 'maximumSpend', 'minimumReceive', 'estimatedFeeLamports', 'accountCreationLamports', 'maximumNetworkCostLamports', 'computeUnitLimit', 'computeUnitPrice']),
          asset: pick(r.asset, ['symbol', 'mint', 'decimals', 'program', 'native']), position: pick(r.position, ['kind', 'address', 'id', 'created']),
          before: lendingPositionView(r.before), after: lendingPositionView(r.after),
          risk: pick(r.risk, ['model', 'policy', 'applies', 'measuredBps', 'liquidationBps', 'limitBps', 'passed']),
          setup: list(r.setup, ['kind', 'address', 'lamports', 'recoverable']), instructions: list(r.instructions, ['programId', 'name']),
          provider: r.provider === null || r.provider === undefined ? null : pick(r.provider, ['kind', 'observedAt']),
          simulation: { ...pick(simulation, ['slot', 'unitsConsumed', 'ownerLamportsBefore', 'ownerLamportsAfter']),
            tokens: list(simulation.tokens, ['account', 'mint', 'decimals', 'role', 'before', 'after', 'closed']) } },
        canonicalArtifacts: canonicalArtifacts(r) };
    }
    case 'lending-composition': {
      const r = obj(Array.isArray(record.reviews) ? record.reviews[0] : null), fields = obj(r.fields);
      return { kind: 'LENDING_COMPOSITION', provenance: String(record.provenance), observedAt: null, expiresAt: String(r.expiresAt),
        facts: { ...pick(fields, ['chain', 'supplyAmount', 'borrowAmount', 'slippageBps', 'owner']), ...pick(r, ['gasPrice', 'gasBudget', 'l1FeeUpperBound']),
          steps: Array.isArray(r.calls) ? r.calls.map(c => String(obj(c).id)).slice(0, 16) : [] },
        canonicalArtifacts: canonicalArtifacts(r) };
    }
    default: return fail();
  }
}

// BUILD-FLOFI-STUDIO-UNIVERSAL-002: the guard is dependency-free in src/platform/output-guard.ts so the Studio catalog (loaded by plain-Node
// tooling) can apply it per entry; every importer of this module keeps the same function.
export { assertSafeOutput } from '../platform/output-guard.ts';
