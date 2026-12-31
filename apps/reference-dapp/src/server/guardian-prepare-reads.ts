// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: everything a Guardian's preparation reads, and the one way it refuses. Each read is the reader some surface already uses, asked again for
 * exactly the verified wallet of the call: a scan, a balance or an Aave account that was cached before the owner asked is not used. (A lending market's own figures may be up to 30
 * seconds old, as everywhere.) Read-only: nothing here simulates, signs, sends or logs, and an answer that is not whole is a closed code, never a part of one.
 */
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { decodeWhirlpool, orcaLiquidityTickArray, readSolanaAccounts, rpcHex, supplyCall, type AaveMarketCatalog, type SolanaLendingMarketView,
  type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { committedTo, type CommitmentReader } from '../automations/commitments.ts';
import { createReadSources, type ReadSources } from '../automations/condition-observer.ts';
import { OFF_SOURCE } from '../automations/price-source.ts';
import type { GuardianPrepareDetail } from '../automations/views.ts';
import { amountBalance } from '../domain/amount-shortcuts.ts';
import type { PositionProtocol, PositionScan, PositionWallet } from '../domain/defi-positions.ts';
import type { GuardianPrepareCode } from '../domain/guardian-prepare-text.ts';
import type { DraftToken } from '../domain/guardian-workflow.ts';
import type { TickRange } from '../domain/liquidity-rebalance.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import type { WalletPortfolio } from '../domain/wallet-portfolio.ts';
import type { YieldReadPort } from '../domain/yield-market.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import { PLATFORM_FEE_BPS } from '../platform-fee/policy.ts';
import { mapBounded, READ_FAN_OUT } from '../platform/bounded-reads.ts';
import { deploymentEngineRuntime, type EngineRuntime } from '../platform/index.ts';
import type { FlowName } from '../../backend/flows.ts';
import { aaveMarketReserves, type AaveMarketReservesResult } from './aave-market-reads.ts';
import { strategyCatalogPreparer } from './authoring-catalogs.ts';
import { catalogNetworkOfChain } from './catalog-networks.ts';
import { forgetWalletPositions, readWalletPositions, solanaPositionSource } from './defi-positions.ts';
import { POSITION_EVM_METHODS } from './defi-positions-evm.ts';
import type { RunHistory, SalesQuery, SentRuns } from './guardian-prepare-runs.ts';
import type { Sale } from './position-exit-receipt.ts';
import type { Rpc } from './public-testnet-service.ts';
import { createSolanaRpc } from './solana-rpc.ts';
import { forgetSolanaLendingReads, solanaLendingMarketsRead } from './solana-lending-reads.ts';
import { portfolioGate, readWalletPortfolio, scopedRpc, strictFlowMode, withBudget } from './wallet-portfolio.ts';
import { yieldService } from './yield-service.ts';
import { readBuildEstimate } from './build-estimate.ts';
import type { BuildEstimateResult } from '../domain/build-estimate.ts';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';

type Env = Readonly<Record<string, string | undefined>>;
/** Another way to do the same thing, for the owner to pick: ask again with it as `target.asset`, or as `market`. */
export type PrepareChoice = NonNullable<GuardianPrepareDetail['choices']>[number];
/** Why nothing is prepared: a closed code, and for its owner's own screen what is missing or what can be picked. */
export class Refusal extends Error {
  readonly detail: GuardianPrepareDetail;
  constructor(code: GuardianPrepareCode, detail: GuardianPrepareDetail = {}) { super(code); this.detail = detail; }
}
export const refuse = (code: GuardianPrepareCode, detail?: GuardianPrepareDetail): never => { throw new Refusal(code, detail); };

/** The price of a pool as it is now, in its own fixed point, and its tick. */
export type PoolNow = { readonly sqrtPrice: bigint; readonly tick: number };
/** Tests, and callers that hold a reader of their own. Each one replaces one read; none changes what is checked. */
export type GuardianPrepareSeams = {
  readonly positions?: (wallet: PositionWallet) => Promise<readonly PositionScan[]>;
  readonly aave?: (chain: string, owner: string) => Promise<AaveMarketReservesResult>;
  readonly solanaMarkets?: (protocols: readonly SolanaLendingProtocol[]) => Promise<{ readonly markets: readonly SolanaLendingMarketView[] }>;
  readonly balances?: (wallet: PositionWallet) => Promise<WalletPortfolio>;
  readonly yields?: YieldReadPort;
  readonly pool?: (pool: { readonly chain: string; readonly address: string }) => Promise<PoolNow>;
  /** Whether the Orca pool holds the accounts both ends of a range keep their ticks in. */ readonly rangeOpen?: (range: TickRange) => Promise<boolean>;
  readonly engine?: EngineRuntime;
  readonly prepareCatalogs?: (strategy: unknown) => Promise<boolean>;
  /** What the wallet's open work still needs (`automations/commitments.ts`), bound to this deployment's database. Absent: it was not checked, and the workflow says so. */
  readonly commitments?: CommitmentReader | null;
  /** What the wallet already sent, from this deployment's database (`guardian-prepare-runs.ts`). Absent: the engine's own list of each flow, which counts simulations too. */
  readonly sentRuns?: RunHistory['sentRuns'];
  /** The same for the swaps that have no run of a flow. Absent: nobody can say, so no second step is built. */ readonly soldInRuns?: RunHistory['soldInRuns'];
  /** What a bridge step would deliver now, from its providers' own quotes. */ readonly bridgeQuote?: (workflow: SemanticWorkflow, nodeId: string, owner: string) => Promise<BuildEstimateResult>;
  /** Whether FloFi's fee is collected here now; default: this deployment's own activation. */ readonly feeCollected?: boolean;
};

// ── A pool ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The pool's price from its own slot0. */
export async function uniswapPoolNow(rpc: Rpc, address: string): Promise<PoolNow> {
  const words = rpcHex(await rpc('eth_call', [{ to: address, data: supplyCall('slot0()') }, 'latest'])).slice(2);
  if (words.length < 128) return refuse('GUARDIAN_PREPARE_POOL_UNREADABLE');
  // An int24 is sign-extended to the whole word.
  return { sqrtPrice: BigInt(`0x${words.slice(0, 64)}`), tick: Number(BigInt.asIntN(24, BigInt(`0x${words.slice(64, 128)}`))) };
}
/** The registered Whirlpool's price, from the account itself. */
export async function orcaPoolNow(rpc: SolanaRpc): Promise<PoolNow> {
  const { slot, accounts: [account] } = await readSolanaAccounts(rpc, [ORCA.pool.address]);
  if (account?.owner !== ORCA.programs.whirlpool) return refuse('GUARDIAN_PREPARE_POOL_UNREADABLE');
  const pool = decodeWhirlpool(ORCA.pool.address, account.data, slot), { tickSpacing, tokenMintA, tokenMintB } = pool;
  const registered = pool.whirlpoolsConfig === ORCA.whirlpoolsConfig && tickSpacing === ORCA.pool.tickSpacing && tokenMintA === ORCA.token0.mint && tokenMintB === ORCA.token1.mint;
  return registered ? { sqrtPrice: BigInt(pool.sqrtPrice), tick: pool.tickCurrentIndex } : refuse('GUARDIAN_PREPARE_POOL_UNSUPPORTED');
}
/** A Whirlpool keeps its ticks in accounts of 88. A range that ends in one nobody opened cannot be used without paying to open it, which FloFi's step does not do. */
export async function orcaRangeOpen(rpc: SolanaRpc, { tickLower, tickUpper }: TickRange): Promise<boolean> {
  const keys = [...new Set([tickLower, tickUpper].map(tick => orcaLiquidityTickArray(ORCA.pool.address, tick, ORCA.pool.tickSpacing)))], { accounts } = await readSolanaAccounts(rpc, keys);
  return accounts.every(account => account?.owner === ORCA.programs.whirlpool && Buffer.from(account.data.slice(0, 8)).toString('hex') === ORCA.tickArrayDiscriminator);
}
const READ_MS = 12_000;
/** One read of a pool within its budget, through the same gate and client as the wallet's position scan. */
const poolReads = (env: Env) => ({
  evm: (chain: string, address: string) => withBudget(async signal => {
    const network = catalogNetworkOfChain(chain) ?? refuse('GUARDIAN_PREPARE_POOL_UNSUPPORTED'), mode = await portfolioGate(network.id, env, signal);
    return mode === 'off' ? refuse('GUARDIAN_PREPARE_STEP_NOT_ENABLED') : uniswapPoolNow(scopedRpc(network.rpc(mode, env, POSITION_EVM_METHODS), signal), address);
  }, READ_MS, 'GUARDIAN_PREPARE_POOL_UNREADABLE'),
  orca: <T,>(read: (rpc: SolanaRpc) => Promise<T>) => withBudget(async signal => {
    const source = solanaPositionSource(env, await strictFlowMode('orca-liquidity-mainnet', env, signal));
    return source ? read(scopedRpc(createSolanaRpc(source.endpoint, source.loopback), signal)) : refuse('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
  }, READ_MS, 'GUARDIAN_PREPARE_POOL_UNREADABLE'),
});

// ── The reads of one preparation ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A network that is switched off here is not a failed read, and a reader with no room now is worth asking again. */
const OFF = /NOT_ENABLED|NETWORK_UNAVAILABLE/, BUSY = /BUSY|RATE_LIMITED/;
/** A run that was only simulated, authorized or prepared: nothing left FloFi. An EVM swap that is PREPARED is in the hands of the wallet, which sends it itself. */
const UNASKED: readonly string[] = Object.freeze(['SIMULATED', 'AUTHORIZED']), UNSENT: readonly string[] = Object.freeze([...UNASKED, 'PREPARED']);
/** How many runs of a flow the engine lists. */
const LISTED = 25;
/** The records of a wallet's runs. `all`: false when there are more than were read. */
export type Records = { readonly records: readonly unknown[]; readonly all: boolean };
const same = (a: string | null, b: string): boolean => a !== null && (b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);
/** A read that throws is this code. One that was refused keeps its own. */
async function closed<T>(read: () => Promise<T>, code: GuardianPrepareCode): Promise<T> {
  try { return await read(); } catch (cause) { if (cause instanceof Refusal) throw cause; return refuse(code); }
}
const once = <T,>(read: () => T): (() => T) => { let made: { readonly value: T } | undefined; return () => (made ??= { value: read() }).value; };

export type PrepareReads = ReturnType<typeof prepareReads>;
/** For one wallet and one recipe. Each read is made when the recipe needs it, and at most once. */
export function prepareReads(owner: PositionWallet, now: Date, env: Env, seams: GuardianPrepareSeams = {}) {
  const engine = seams.engine ?? deploymentEngineRuntime(env), pools = poolReads(env);
  const sources = once(() => createReadSources({ price: OFF_SOURCE, tokens: null, portfolio: null, yields: seams.yields ?? yieldService(env) }));
  const rates: ReadSources['rates'] = (subjects, at) => sources().rates(subjects, at);
  const pool = seams.pool ?? (({ chain, address }) => chain === ORCA.chain ? pools.orca(orcaPoolNow) : pools.evm(chain, address));
  const rangeOpen = seams.rangeOpen ?? (range => pools.orca(rpc => orcaRangeOpen(rpc, range)));
  const scans = once(async () => {
    try {
      if (seams.positions) return await seams.positions(owner);
      forgetWalletPositions(owner, now.getTime());
      if (owner.namespace === 'solana') forgetSolanaLendingReads(owner.address);
      return await readWalletPositions(owner);
    } catch (cause) { return refuse(cause instanceof Error && BUSY.test(cause.message) ? 'GUARDIAN_PREPARE_BUSY' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE'); }
  });
  const prepareCatalogs = seams.prepareCatalogs ?? strategyCatalogPreparer(env);
  const listed = async (flow: FlowName, unsent: readonly string[]): Promise<SentRuns> => {
    const read = await engine.runs?.(flow, owner.address), runs = read?.ok ? read.value : refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    return { runIds: runs.filter(run => run.flow === flow && !unsent.includes(run.status)).map(run => run.runId), all: runs.length < LISTED };
  };
  const portfolio = once(() => closed(() => {
    const [evm, solana] = owner.namespace === 'eip155' ? [owner.address, null] : [null, owner.address];
    // `settled`: a snapshot made before this request is dropped, and the wallet is read again.
    return seams.balances?.(owner) ?? readWalletPortfolio({ evm, solana }, env, { settled: true });
  }, 'GUARDIAN_PREPARE_BALANCE_UNREADABLE'));
  return Object.freeze({
    engine, rates, prepareCatalogs,
    feeBps: seams.feeCollected ?? platformFeeActivation(env, now.getTime()).collection.active ? BigInt(PLATFORM_FEE_BPS) : 0n,
    /** One protocol's scan of the wallet. `chain`: Uniswap has one scan per network. */
    async scan(protocol: PositionProtocol, chain: string): Promise<PositionScan> {
      const scan = (await scans()).find(item => item.protocol === protocol && item.chain === chain) ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
      switch (scan.status) {
        case 'NETWORK_UNAVAILABLE': case 'UNSUPPORTED': return refuse('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
        case 'UNAVAILABLE': return refuse('GUARDIAN_PREPARE_POSITION_UNREADABLE');
        default: return scan;
      }
    },
    /** One Aave market with the owner's own account in it. */
    async aave(chain: string): Promise<AaveMarketCatalog> {
      const read = await (seams.aave ?? ((network, wallet) => aaveMarketReserves(network, wallet, { env, fresh: true })))(chain, owner.address);
      return read.ok ? read.value : refuse(OFF.test(read.code) ? 'GUARDIAN_PREPARE_STEP_NOT_ENABLED' : BUSY.test(read.code) ? 'GUARDIAN_PREPARE_BUSY' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
    },
    solanaMarkets: async (protocol: SolanaLendingProtocol): Promise<readonly SolanaLendingMarketView[]> =>
      (await closed(() => (seams.solanaMarkets ?? (wanted => solanaLendingMarketsRead(env, wanted)))([protocol]), 'GUARDIAN_PREPARE_POSITION_UNREADABLE')).markets,
    /**
     * What the wallet holds of a token and can move, or null when that was not read. `native`: its network's own coin. A missing token is zero only when every token of the
     * network was checked, and a part its issuer froze is not the owner's to move.
     */
    async held({ chain, symbol, address, decimals }: DraftToken, native: boolean): Promise<bigint | null> {
      const read = await portfolio(), network = read.networks.find(item => item.chain === chain);
      if (!network) return null;
      const balance = amountBalance(read, { networkId: network.id, ecosystem: network.ecosystem, chain, symbol, address: native ? null : address, decimals, native, listed: true });
      const frozen = read.holdings.find(item => item.networkId === network.id && item.native === native && (native || same(item.address, address)))?.frozenUnits;
      if (balance.kind !== 'READY') return null;
      const free = balance.units - BigInt(frozen ?? '0');
      return free > 0n ? free : 0n;
    },
    /** What open work needs of an asset (`<network>:<address | native>`); null when this caller has no reader for it. */
    async committed(assetKey: string): Promise<bigint | null> {
      const { commitments } = seams;
      if (!commitments) return null;
      const read = await closed(() => commitments(owner, now), 'GUARDIAN_PREPARE_COMMITMENTS_UNREADABLE');
      return read.ok ? committedTo(read.byAsset, assetKey).units : refuse('GUARDIAN_PREPARE_COMMITMENTS_UNREADABLE');
    },
    async pool(place: { readonly chain: string; readonly address: string }): Promise<PoolNow> {
      const read = await closed(() => pool(place), 'GUARDIAN_PREPARE_POOL_UNREADABLE');
      return read.sqrtPrice > 0n && Number.isSafeInteger(read.tick) ? read : refuse('GUARDIAN_PREPARE_POOL_UNREADABLE');
    },
    rangeOpen: (range: TickRange): Promise<boolean> => closed(() => rangeOpen(range), 'GUARDIAN_PREPARE_POOL_UNREADABLE'),
    /**
     * The durable records of the wallet's own latest runs of one flow that sent something. One that cannot be read makes all of them unreadable: it may be the one that matters.
     * `swapsSince`: of a swap flow, only what may have landed from then on (null: everything), with what its wallet was asked and did not answer.
     */
    records: (flow: FlowName, swapsSince?: Date | null): Promise<Records> => closed(async () => {
      const unsent = swapsSince === undefined ? UNSENT : UNASKED;
      const { runIds, all } = await (seams.sentRuns?.({ flow, owner: owner.address, unsent, since: swapsSince ?? null }) ?? listed(flow, unsent));
      return { all, records: await mapBounded(runIds, READ_FAN_OUT, async runId => {
        const read = await engine.record?.(flow, runId, owner.address);
        return read?.ok ? read.value : refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE');
      }) };
    }, 'GUARDIAN_PREPARE_RUNS_UNREADABLE'),
    /** A quote of a bridge step. It is read-only, binds nothing, and one that did not come is said as such. */
    bridgeQuote: (workflow: SemanticWorkflow, nodeId: string): Promise<BuildEstimateResult | null> =>
      (seams.bridgeQuote ?? ((flow, node, wallet) => readBuildEstimate({ workflow: flow, nodeId: node, owner: wallet }, env)))(workflow, nodeId, owner.address).catch(() => null),
    /** Whether a swap that has no run of a flow sold one of these coins, or may still. */
    soldInRuns: (sale: Omit<SalesQuery, 'owner'>): Promise<Sale> =>
      closed(async () => seams.soldInRuns ? seams.soldInRuns({ ...sale, owner }, now, prepareCatalogs) : refuse('GUARDIAN_PREPARE_RUNS_UNREADABLE'), 'GUARDIAN_PREPARE_RUNS_UNREADABLE'),
  });
}
/** A token of a network by its own address; native SOL by its wrapped mint, as the engine names it. */
export function tokenAt(chain: string, token: { readonly symbol: string; readonly address: string; readonly decimals: number }): DraftToken {
  const network = networkIdentity(chain)?.key ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
  return { chain, network, address: chain.startsWith('eip155:') ? token.address.toLowerCase() : token.address, symbol: token.symbol, decimals: token.decimals };
}
/** Native SOL: what a wallet pays fees with, and what a pool or a market takes as SOL. */
export const isNativeSol = (token: DraftToken): boolean => token.address === SOLANA_MAINNET_TOKENS.SOL.mint;
