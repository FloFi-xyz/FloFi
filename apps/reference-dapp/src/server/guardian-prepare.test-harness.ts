// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: closed worlds for the suites of the preparation. Each one is a wallet on one of the repository's MOCKED chains, read by FloFi's own
 * readers: the position scans, the Aave and Solana market reads, the yield service. A run is a run of the real service, signed by the scripted wallet of the double. No
 * network, and no key outside the test process.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AAVE_V3_MARKETS, ARBITRUM_BASE_ASSETS, BASE_BASE_ASSETS, catalogAsset, catalogPoolOn, ETHEREUM_BASE_ASSETS, JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET,
  METEORA_DLMM_MAINNET_LIQUIDITY as METEORA, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA, parseArbitrumTokenList, parseBaseTokenList, parseEthereumTokenList, ROBINHOOD_BASE_ASSETS, SOLANA_MAINNET_TOKENS, type AssetCatalog, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, createMockedJupiterLendChain, createMockedKaminoChain, createMockedMeteoraChain, createMockedSolanaDevnetOrca, createMockedSolanaWallet, discoverAaveReserves,
  discoverSolanaLendingPositions, fromBase64, createMockedSolanaJupiter, parseTransaction, readSolanaLendingMarkets, serializeSignedTransaction, toBase64, type MockedJupiterLendOptions, type MockedOrcaOptions, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { createCatalogSwapNode, readConcentratedLiquidity, type SemanticWorkflow, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { aaveReserveConfig, createAaveMarketFixture, type AaveFixturePosition, type AaveFixtureReserve } from '../../../../packages/reference-compiler/test/aave-market-fixture';
import { createUniswapLiquidityChain, UNI_MOCK_CODE_PINS, UNI_OWNER } from '../../e2e/uniswap-liquidity-harness';
import { FLOWS, type FlowName } from '../../backend/flows';
import type { AllocationSwap, GuardianRecipe, MarketChoice } from '../automations/guardian';
import { registerNetworkCatalog } from '../domain/asset-catalogs';
import type { Command } from '../domain/commands';
import type { PositionScan, PositionWallet } from '../domain/defi-positions';
import { editorReducer, initialEditor } from '../domain/editor';
import { orcaPositionRequestOf, uniswapPositionRequestOf } from '../domain/liquidity-positions';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { createSolanaSwapNode } from '../domain/jupiter-authoring';
import { createSwapNode } from '../domain/swap-authoring';
import { networkIdentity } from '../domain/network-registry';
import { lendingPositionKey } from '../domain/solana-lending-positions';
import type { PortfolioNetworkId, WalletPortfolio } from '../domain/wallet-portfolio';
import { workflowSequence } from '../domain/workflow-sequence';
import { composeStrategy, dappReviewContext, reviewContextOf } from '../engine/strategy-engine';
import type { EngineRuntime } from '../platform/index';
import { createPositionMintSigner } from '../wallet/position-mint-signer';
import type { AaveMarketReservesResult } from './aave-market-reads';
import { uniswapPositions, UNISWAP_POSITION_DEPLOYMENTS } from './defi-positions-evm';
import { orcaPositions } from './defi-positions-solana';
import { solanaLendingPositionScan } from './defi-positions-solana-lending';
import { prepareGuardianWorkflow, type GuardianPrepareResult, type GuardianPrepareSeams, type GuardianPrepareTarget } from './guardian-prepare';
import { meteoraPositions } from './meteora-positions';
import { orcaPoolNow, orcaRangeOpen, uniswapPoolNow } from './guardian-prepare-reads';
import { createJupiterService } from './jupiter-service';
import { createOrcaLiquidityService } from './orca-liquidity-service';
import { createPublicTestnetService } from './public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime, officialCatalog } from './robinhood-mainnet.test-harness';
import { solanaLendingJson } from './solana-lending-reads';
import { createUniswapLiquidityService } from './uniswap-liquidity-service';
import { createYieldService, type YieldServiceDeps } from './yield-service';

// ── What every world shares ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const fixture = (name: string) => readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${name}-token-list-fixture.json`, import.meta.url), 'utf8');
export const CATALOGS: Readonly<Record<'ethereum' | 'base' | 'arbitrum-one' | 'robinhood', AssetCatalog>> = { robinhood: officialCatalog(),
  ethereum: parseEthereumTokenList(fixture('ethereum'), '2026-10-17T00:00:00Z'), base: parseBaseTokenList(fixture('base'), '2026-10-11T02:00:00.000Z'),
  'arbitrum-one': parseArbitrumTokenList(fixture('arbitrum'), '2026-10-12T00:00:00Z') };
export type PoolNetwork = keyof typeof CATALOGS;
/** The networks with an Aave market. */
export type EvmNetwork = Exclude<PoolNetwork, 'robinhood'>;
/** The dollar coin of a network's pools. */
export const dollarOf = (network: string): string => network === 'robinhood' ? 'USDG' : 'USDC';
export const registerCatalogs = () => { for (const catalog of Object.values(CATALOGS)) registerNetworkCatalog(catalog); };
export const chainOf = (network: string) => networkIdentity(network)!.chain;
/** An asset of a network's own list, lower-case address. */
export function assetOf(network: PoolNetwork, symbol: string) {
  const found = catalogAsset(CATALOGS[network], { symbol })!;
  return { symbol: found.symbol, address: found.address!.toLowerCase(), decimals: found.decimals };
}

export type StoredRun = { readonly flow: FlowName; readonly runId: string; readonly owner: string; readonly record: unknown; /** As its flow projects it; default: `statusOf`. */ readonly status?: string };
type Raw = Readonly<Record<string, unknown>>;
/** The status a run is listed with (`backend/flows.ts`): the verdict, else where its open request is, else whether it was authorized. */
function statusOf(record: unknown): string {
  const { verdict, attempts, attempt, authorization } = record as { verdict: string; attempts?: readonly Raw[]; attempt?: Raw | null; authorization: unknown };
  const open = attempts ? attempts.find(item => ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(String(item.state))) : attempt;
  return verdict !== 'PENDING' ? verdict : open ? String(open.state) : authorization ? 'AUTHORIZED' : 'SIMULATED';
}
/** Keeps the latest record of each run, as a flow's journal does. */
const recorder = (runs: StoredRun[], flow: FlowName, owner: string) => <T extends { readonly id: string }>(record: T): T => {
  const run = { flow, runId: record.id, owner, record }, at = runs.findIndex(item => item.runId === record.id);
  if (at < 0) runs.push(run); else runs[at] = run;
  return record;
};
const never = async (): Promise<never> => { throw new Error('NOT_ASKED'); };
/** A deployment whose workflow runs and delegated executions sold nothing. */
const NOTHING_ELSE = { soldInRuns: async () => false } as const satisfies GuardianPrepareSeams;
type Deployment = { readonly off?: readonly string[]; /** Whether an owner's wallet may execute, where a flow has a switch for it. */ readonly execution?: boolean; readonly unreadable?: boolean };
/** A deployment with every flow on, or without some. Its record read answers whoever asks for a run by its id, as the flows' own `status` does. */
export function engineWith(runs: () => readonly StoredRun[], { off = [], execution = true, unreadable = false }: Deployment = {}): EngineRuntime {
  const summary = ({ runId, flow, owner, record, status = statusOf(record) }: StoredRun) => ({ runId, flow, status, ownerAccount: owner, hasEvidence: false, updatedAt: '2026-12-23T12:00:00.000Z' });
  return { kind: 'embedded', mode: async flow => off.includes(flow) ? 'off' : 'live', info: async () => ({ executionEnabled: execution }), preview: never, run: never, journal: never, evidence: never,
    runs: async flow => ({ ok: true, value: runs().filter(run => run.flow === flow).slice(-25).reverse().map(summary) }),
    record: async (flow, runId) => {
      const run = runs().find(item => item.flow === flow && item.runId === runId);
      return unreadable || !run ? { ok: false, code: 'RUN_NOT_FOUND' } : { ok: true, value: run.record };
    } };
}

export type Held = { readonly symbol: string; readonly address: string | null; readonly decimals: number; readonly units: bigint; readonly frozen?: bigint };
/** What a wallet holds on some networks, each read whole unless it is `partial`. */
export function portfolioOf(owner: PositionWallet, networks: Readonly<Record<string, readonly Held[]>>, partial: readonly string[] = []): WalletPortfolio {
  const ecosystem = owner.namespace === 'solana' ? 'solana' as const : 'evm' as const, at = '2026-12-23T12:00:00.000Z';
  const network = (id: string) => ({ id: id as PortfolioNetworkId, name: networkIdentity(id)!.name, chain: chainOf(id), chainId: null, ecosystem, status: 'READ', provenance: 'MOCKED', observedAt: at,
    block: null, slot: null, tokens: partial.includes(id) ? 'PARTIAL' : 'ALL', uncheckedTokens: 0, code: null });
  const holding = (id: string, { symbol, address, decimals, units, frozen }: Held) => ({ networkId: id as PortfolioNetworkId, network: networkIdentity(id)!.name, chain: chainOf(id), symbol, name: symbol, address, decimals,
    units: units.toString(), displayUnits: units.toString(), displayBasis: 'RAW' as const, unavailableCode: null, native: address === null, provenance: 'MOCKED' as const, price: null, valueUsd: null, logo: null,
    ...frozen ? { frozenUnits: frozen.toString() } : {} });
  return { format: 'flofi.wallet-portfolio.v2', observedAt: at, accounts: [{ ecosystem, address: owner.address }], networks: Object.keys(networks).map(network),
    holdings: Object.entries(networks).flatMap(([id, held]) => held.filter(item => item.units > 0n).map(item => holding(id, item))),
    pricedTotalUsd: null, unpricedCount: 0, unlisted: 0, priceSource: null, mocked: true } as unknown as WalletPortfolio;
}
const unvalued = <T,>(asset: T) => ({ ...asset, valuation: null });

export type World = { readonly owner: PositionWallet; readonly target: GuardianPrepareTarget; readonly now: () => Date; readonly seams: GuardianPrepareSeams };
export type Change = { readonly target?: Partial<GuardianPrepareTarget>; readonly market?: string; readonly markets?: readonly MarketChoice[]; readonly swaps?: readonly AllocationSwap[]; readonly seams?: GuardianPrepareSeams; readonly owner?: PositionWallet };
/** Asks for a recipe as the service does. */
export function prepare(world: World, recipe: GuardianRecipe, { target, market, markets, swaps, seams, owner = world.owner }: Change = {}): Promise<GuardianPrepareResult> {
  return prepareGuardianWorkflow({ owner, recipe, target: { ...world.target, ...target }, now: world.now(), env: {}, ...market ? { market } : {}, ...markets ? { markets } : {}, ...swaps ? { swaps } : {} }, { ...world.seams, ...seams });
}
/** What an owner's empty Canvas holds after the command: the editor's own reducer, which also refuses what it would not take. */
export function onCanvas(command: Command): SemanticWorkflow {
  const editor = editorReducer(initialEditor(), command, dappReviewContext());
  if (editor.error) throw new Error(editor.error);
  return structuredClone(editor.workflow) as unknown as SemanticWorkflow;
}
/** The workflow of one step, as its own flow takes it. */
function isolated(strategy: unknown): SemanticWorkflow {
  const composed = composeStrategy(strategy);
  if (!composed.ok) throw new Error(composed.code);
  return composed.workflow as unknown as SemanticWorkflow;
}
const directory = (name: string) => mkdtemp(join(tmpdir(), `flofi-guardian-${name}-`));

// ── Pools ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PoolWorld = World & { readonly runs: StoredRun[]; readonly movePrice: (ticks: number) => void; readonly balances: () => readonly [bigint, bigint];
  /** The position command as its owner runs it: simulated, reviewed, signed, sent and observed; or left where `until` says. */
  readonly run: (command: Command, until?: 'SIMULATED' | 'SENT') => Promise<unknown>;
  /** The step that opens a position, run by itself with what it names. */ readonly open: (strategy: unknown, until?: 'SENT') => Promise<unknown>;
  /** What a swap does to the wallet. These doubles have none, so a test says what it paid and what it got. */ readonly swap: (sells: 0 | 1, amountIn: bigint, out: bigint) => void };
function positionChoice(command: Command) {
  if (command.type !== 'MANAGE_LIQUIDITY_POSITION') throw new Error('NOT_A_POSITION_COMMAND');
  return command.choice;
}
const LIQUIDITY_FLOW: Readonly<Record<PoolNetwork, FlowName>> = { ethereum: 'ethereum-liquidity', base: 'base-liquidity', 'arbitrum-one': 'arbitrum-liquidity', robinhood: 'robinhood-liquidity' };
const PINNED = { ethereum: ETHEREUM_BASE_ASSETS, base: BASE_BASE_ASSETS, 'arbitrum-one': ARBITRUM_BASE_ASSETS, robinhood: ROBINHOOD_BASE_ASSETS };
/** 2,997 USDC for one WETH, in each pool's own order. */
export const TICK_OF_3000 = 196_266;
export type UniswapSeed = { /** The other token of the pool; default WETH. */ readonly pair?: 'WETH' | 'cbBTC' | 'TSLA'; readonly full?: boolean; readonly liquidity?: bigint;
  /** Recorded as owed. */ readonly owed?: readonly [bigint, bigint]; /** Accrued since. */ readonly fees?: readonly [bigint, bigint] };
/** A wallet with one 0.05% position of WETH against the network's dollar coin, opened elsewhere at the pool's price, 1,000 ticks wide on each side. */
export async function uniswapWorld(network: PoolNetwork, seed: UniswapSeed = {}): Promise<PoolWorld & { readonly chain: ReturnType<typeof createUniswapLiquidityChain> }> {
  const { pair = 'WETH' } = seed, caip = chainOf(network), catalog = CATALOGS[network], dollar = dollarOf(network), { name } = networkIdentity(network)!;
  const profile = catalogPoolOn(caip, assetOf(network, pair), assetOf(network, dollar), 500), tokens = [profile.token0, profile.token1] as const, wethFirst = tokens[0].symbol === 'WETH';
  // One cbBTC is 100,000 USDC, and one TSLA 400 USDG.
  const priced = pair === 'WETH' ? TICK_OF_3000 : (pair === 'TSLA' ? 216_420 : -69_082) * (tokens[0].symbol === dollar ? 1 : -1);
  const stock = pair === 'TSLA' ? catalogAsset(catalog, { symbol: pair })! : null;
  const chain = createUniswapLiquidityChain({ profile, tick: wethFirst ? -priced : priced, usdc: wethFirst ? 10n ** 18n : 1_000_000_000n, weth: wethFirst ? 1_000_000_000n : 10n ** 18n,
    ...stock ? { stocks: { [stock.address!]: { uid: stock.stock!.officialId, multiplierWad: BigInt(stock.stock!.multiplierWad) } } } : {} });
  const around = Math.floor(chain.snapshot.tick / 10) * 10, [tickLower, tickUpper] = seed.full ? [-887_270, 887_270] : [around - 1_000, around + 1_000];
  const positionId = chain.seedPosition({ tickLower, tickUpper, liquidity: seed.liquidity ?? 2_000_000_000_000_000n, ...seed.owed ? { owed0: seed.owed[0], owed1: seed.owed[1] } : {} });
  if (seed.fees) chain.accrueFees(positionId, ...seed.fees);
  const service = createUniswapLiquidityService({ storage: createFileExecutionStorage(await directory(network), 'UNISWAP_LIQUIDITY_BUSY'), rpc: never, rpcs: { [caip]: chain.rpc }, provenance: 'MOCKED',
    now: chain.clock, mockedCodePins: UNI_MOCK_CODE_PINS, executionEnabled: true, catalog: { chain: caip, catalogFor: async () => catalog, codePins: chain.catalogPins } });
  const owner: PositionWallet = { namespace: 'eip155', address: UNI_OWNER }, runs: StoredRun[] = [], keep = recorder(runs, LIQUIDITY_FLOW[network], UNI_OWNER);
  const balanceOf = (coin: 0 | 1) => chain.snapshot.balances[tokens[coin].address]![UNI_OWNER] ?? 0n, balances = () => [balanceOf(0), balanceOf(1)] as const;
  const seams: GuardianPrepareSeams = { ...NOTHING_ELSE, engine: engineWith(() => runs), prepareCatalogs: async () => true, feeCollected: false, pool: ({ address }) => uniswapPoolNow(chain.rpc, address),
    positions: async wallet => {
      const scan = await uniswapPositions(chain.rpc, UNISWAP_POSITION_DEPLOYMENTS[network], wallet.address, chain.clock(), PINNED[network].assets, unvalued, false, { network: name, catalog });
      return [{ protocol: 'Uniswap V3', network: name, chain: caip, provenance: 'MOCKED', ...scan }];
    },
    balances: async wallet => portfolioOf(wallet, { [network]: [{ symbol: 'ETH', address: null, decimals: 18, units: chain.snapshot.native[UNI_OWNER] ?? 0n },
      { ...tokens[0], units: balanceOf(0) }, { ...tokens[1], units: balanceOf(1) }] }) };
  return { owner, now: chain.clock, target: { network, protocol: 'Uniswap V3', positionId: `${caip}:Uniswap V3:${positionId}`, asset: null }, seams, runs, balances, chain,
    movePrice: ticks => chain.movePrice(ticks),
    swap(sells, amountIn, out) {
      const held = chain.snapshot.balances;
      held[tokens[sells].address]![UNI_OWNER]! -= amountIn;
      held[tokens[sells === 0 ? 1 : 0].address]![UNI_OWNER]! += out;
      chain.advance(2);
    },
    async run(command, until) {
      const workflow = onCanvas(command), { id, review } = keep(await service.positionSimulate(workflow, UNI_OWNER, uniswapPositionRequestOf(positionChoice(command))));
      if (until === 'SIMULATED') return service.loadAny(id);
      await service.positionReview(id, review.commitment, workflow);
      const begun = await service.positionBegin(id, UNI_OWNER, workflow);
      await service.positionHandoff(id);
      const sent = keep(await service.positionReport(id, { kind: 'HASH', hash: chain.wallet.send(begun.transaction) }));
      return until === 'SENT' ? sent : keep(await service.positionObserve(id));
    },
    async open(strategy, until) {
      const workflow = isolated(strategy), { id, review } = keep(await service.simulate(workflow, UNI_OWNER));
      await service.review(id, review.commitment, workflow);
      // Two approvals and the mint.
      for (let step = 0; step < 3; step += 1) {
        const begun = await service.begin(id, UNI_OWNER, workflow);
        await service.handoff(id);
        const sent = keep(await service.report(id, { kind: 'HASH', hash: chain.wallet.send(begun.transaction) }));
        if (until === 'SENT' && step === 2) return sent;
        const seen = keep(await service.observe(id));
        if (seen.verdict !== 'PENDING') return seen;
      }
      throw new Error('NOT_OPENED');
    } };
}

const { USDC, USDT } = SOLANA_MAINNET_TOKENS;
export type OrcaSeed = { readonly liquidity?: bigint; readonly owed?: readonly [bigint, bigint]; readonly accrue?: { readonly a: string; readonly b: string }; readonly lamports?: bigint; readonly usdc?: bigint };
/** A wallet with one SOL/USDC position on the verified Whirlpool. The pool's price moves when a test moves it. */
export async function orcaWorld(seed: OrcaSeed = {}): Promise<PoolWorld & { readonly env: ReturnType<typeof createMockedSolanaDevnetOrca>; readonly mint: string }> {
  const options: { -readonly [K in keyof MockedOrcaOptions]: MockedOrcaOptions[K] } = { liquidityProfile: ORCA, ...seed.accrue ? { accrueFees: seed.accrue } : {} };
  const env = createMockedSolanaDevnetOrca(options), wallet = createMockedSolanaWallet(), owner: PositionWallet = { namespace: 'solana', address: wallet.owner }, [owedA, owedB] = seed.owed ?? [10n, 20n];
  env.fund(wallet.owner, seed.lamports ?? 3_000_000_000n, seed.usdc ?? 50_000_000n);
  const mint = env.seedPosition({ owner: wallet.owner, liquidity: seed.liquidity ?? 4_000_000_000n, tickLower: -39_104, tickUpper: -36_992, feeOwedA: owedA, feeOwedB: owedB });
  let clock = Date.parse('2026-12-23T12:00:00.000Z');
  const now = () => new Date(clock), runs: StoredRun[] = [], keep = recorder(runs, 'orca-liquidity-mainnet', wallet.owner);
  const service = createOrcaLiquidityService({ rpc: env.rpc, journalDir: await directory('orca'), profile: ORCA, provenance: 'MOCKED', executionEnabled: true, now: () => clock });
  const account = associatedTokenAddress(wallet.owner, USDC.mint, ORCA.programs.token, ORCA.programs.associatedToken);
  const balances = () => [env.state.lamports.get(wallet.owner) ?? 0n, env.state.tokens.get(account)?.amount ?? 0n] as const;
  const seams: GuardianPrepareSeams = { ...NOTHING_ELSE, engine: engineWith(() => runs), prepareCatalogs: async () => true, feeCollected: false, pool: () => orcaPoolNow(env.rpc), rangeOpen: range => orcaRangeOpen(env.rpc, range),
    positions: async ({ address }) => [{ protocol: 'Orca Whirlpools', network: 'Solana', chain: ORCA.chain, provenance: 'MOCKED', ...await orcaPositions(env.rpc, address, now(), unvalued) }],
    balances: async who => portfolioOf(who, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units: balances()[0] }, { symbol: 'USDC', address: USDC.mint, decimals: 6, units: balances()[1] }] }) };
  return { owner, now, target: { network: 'solana', protocol: 'Orca Whirlpools', positionId: `${ORCA.chain}:Orca Whirlpools:${mint}`, asset: null }, seams, runs, balances, env, mint,
    movePrice(ticks) { options.priceShiftTicks = (options.priceShiftTicks ?? 0) + ticks; clock += 2_000; },
    swap(sells, amountIn, out) {
      env.state.lamports.set(wallet.owner, balances()[0] + (sells === 0 ? -amountIn : out));
      env.state.tokens.get(account)!.amount += sells === 0 ? out : -amountIn;
    },
    async run(command, until) {
      const workflow = onCanvas(command), { id, review } = keep(await service.simulate(workflow, wallet.owner, orcaPositionRequestOf(positionChoice(command))));
      if (until === 'SIMULATED') return service.load(id);
      await service.review(id, review.commitment, workflow);
      const begun = await service.begin(id, wallet.owner, workflow);
      await service.submit(id, wallet.sign(begun.unsignedTransaction));
      const sent = keep(await service.load(id));
      return until === 'SENT' ? sent : keep(await service.observe(id));
    },
    async open(strategy, until) {
      const workflow = isolated(strategy), key = await createPositionMintSigner(), { id, review } = keep(await service.simulate(workflow, wallet.owner, { operation: 'OPEN', positionMint: key.address }));
      await service.review(id, review.commitment, workflow);
      const begun = await service.begin(id, wallet.owner, workflow), { signatures, message } = parseTransaction(fromBase64(wallet.sign(begun.unsignedTransaction), 2_048));
      await service.submit(id, toBase64(serializeSignedTransaction([signatures[0]!, await key.sign(message)], message)));
      const sent = keep(await service.load(id));
      return until === 'SENT' ? sent : keep(await service.observe(id));
    } };
}

export type MeteoraSeed = { readonly amounts?: readonly [bigint, bigint]; readonly fees?: readonly [bigint, bigint]; readonly lamports?: bigint; readonly usdc?: bigint };
/** A wallet with one SOL/USDC position in the registered Meteora pool, 20 bins wide on each side. The price moves in bins. */
export async function meteoraWorld(seed: MeteoraSeed = {}): Promise<PoolWorld & { readonly env: ReturnType<typeof createMockedMeteoraChain>; readonly address: string }> {
  const env = createMockedMeteoraChain(), wallet = createMockedSolanaWallet(), owner: PositionWallet = { namespace: 'solana', address: wallet.owner }, [amountX, amountY] = seed.amounts ?? [400_000_000n, 42_000_000n], [feeX, feeY] = seed.fees ?? [30_000_000n, 4_000_000n];
  env.fund(wallet.owner, seed.lamports ?? 3_000_000_000n, seed.usdc ?? 50_000_000n);
  const address = env.seedPosition({ owner: wallet.owner, tickLower: env.activeBin - 20, tickUpper: env.activeBin + 20, amountX, amountY, feeX, feeY });
  let clock = Date.parse('2026-12-23T12:00:00.000Z');
  const now = () => new Date(clock), runs: StoredRun[] = [], keep = recorder(runs, 'meteora-liquidity-mainnet', wallet.owner), account = env.ata(wallet.owner, USDC.mint);
  const service = createOrcaLiquidityService({ rpc: env.rpc, journalDir: await directory('meteora'), profile: METEORA, provenance: 'MOCKED', executionEnabled: true, now: () => clock }), world = () => env.state.world;
  const balances = () => [world().lamports.get(wallet.owner) ?? 0n, world().tokens.get(account)?.amount ?? 0n] as const;
  const seams: GuardianPrepareSeams = { ...NOTHING_ELSE, engine: engineWith(() => runs), prepareCatalogs: async () => true, feeCollected: false, pool: never,
    positions: async who => [{ protocol: 'Meteora DLMM', network: 'Solana', chain: METEORA.chain, provenance: 'MOCKED', ...await meteoraPositions(env.rpc, who.address, now(), unvalued) }],
    balances: async who => portfolioOf(who, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units: balances()[0] }, { symbol: 'USDC', address: USDC.mint, decimals: 6, units: balances()[1] }] }) };
  return { owner, now, target: { network: 'solana', protocol: 'Meteora DLMM', positionId: `${METEORA.chain}:Meteora DLMM:${address}`, asset: null }, seams, runs, balances, env, address,
    movePrice(bins) { env.moveTo(env.activeBin + bins); clock += 2_000; },
    swap(sells, amountIn, out) { world().lamports.set(wallet.owner, balances()[0] + (sells === 0 ? -amountIn : out)); world().tokens.get(account)!.amount += sells === 0 ? out : -amountIn; },
    async run(command, until) {
      const workflow = onCanvas(command), { id, review } = keep(await service.simulate(workflow, wallet.owner, orcaPositionRequestOf(positionChoice(command))));
      if (until === 'SIMULATED') return service.load(id);
      await service.review(id, review.commitment, workflow);
      const begun = await service.begin(id, wallet.owner, workflow);
      await service.submit(id, wallet.sign(begun.unsignedTransaction));
      const sent = keep(await service.load(id));
      return until === 'SENT' ? sent : keep(await service.observe(id));
    },
    open: never };
}

// ── Swaps ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The same swap as its flow keeps it at each moment. ASKED: the wallet has the request and gave no answer. */
export type SwapStages = Readonly<Record<'SIMULATED' | 'ASKED' | 'SENT' | 'DONE', StoredRun>>;
const stored = (flow: FlowName, owner: string, record: unknown): StoredRun => {
  const { run } = FLOWS[flow].projector('run.jsonl', new TextEncoder().encode(`${JSON.stringify(record)}\n`))!;
  return { flow, runId: run.runId, owner, record: structuredClone(record), status: run.status };
};
/** One swap of the Uniswap wallet on Base by the real swap service, on a MOCKED chain of its own, that lands in block `at`. */
export async function baseSwap(sells: 'WETH' | 'USDC' | 'cbBTC', at: number, now: Date): Promise<SwapStages> {
  const catalog = CATALOGS.base, [from, to] = [sells, sells === 'USDC' ? 'WETH' : 'USDC'].map(symbol => catalogAsset(catalog, { symbol })!) as [CanonicalAsset, CanonicalAsset];
  let clock = now.getTime();
  const chain = createRobinhoodMockChain(catalog, { now: () => clock, network: 'base' }), amount = 10n ** BigInt(from.decimals) / 100n;
  chain.addPool(from.address!, to.address!, { fee: 500, liquidity: 10n ** 24n, rate: { [from.address!]: 10n ** BigInt(18 + to.decimals - from.decimals + (sells === 'USDC' ? -3 : 3)), [to.address!]: 10n ** BigInt(18 + from.decimals - to.decimals) } });
  chain.fund(from.address!, UNI_OWNER, amount * 10n);
  chain.fundNative(UNI_OWNER, 10n ** 18n);
  chain.state.head = at - 2;
  const service = createPublicTestnetService({ rpc: never, rpcs: { [from.chain]: chain.rpc }, journalDir: await directory('swap'), idPrefix: 'bas', now: () => new Date(clock), catalog: mockCatalogRuntime(catalog) });
  const ref = (token: CanonicalAsset) => ({ chain: token.chain, address: token.address!, decimals: token.decimals, officialId: null });
  const { quote: { executionId: id } } = await service.prepare({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [],
    // Base's own pair is authored by its symbols, as the chat and the Canvas do.
    nodes: [sells === 'cbBTC' ? createCatalogSwapNode('node-002', { chain: from.chain, input: ref(from), output: ref(to), amount: amount.toString(), slippageBps: 50 })
      : createSwapNode('node-002', sells === 'USDC' ? 'USDC_TO_WETH' : 'WETH_TO_USDC', '0.01', '50', cryptoReviewContext('Base'))] }, UNI_OWNER);
  const seen = () => stored('base-swap', UNI_OWNER, service.load(id)), send = async () => { const { attempt, tx } = await service.begin(id, UNI_OWNER); return () => service.report(id, attempt.attemptId, { kind: 'HASH', txHash: chain.apply(tx) }); };
  const SIMULATED = seen();
  service.review(id, service.load(id).quote.manifestHash);
  (await send())();
  await service.observe(id);
  clock += 5_000;
  service.review(id, (await service.refresh(id)).quote.manifestHash);
  const answer = await send(), ASKED = seen();
  answer();
  const SENT = seen();
  await service.observe(id);
  return { SIMULATED, ASKED, SENT, DONE: seen() };
}
/** One swap by the real Jupiter service, on a MOCKED chain and with a key of its own, that lands in slot `at`; its record then names `owner`. */
export async function jupiterSwap(sells: 'SOL' | 'USDC', at: number, now: Date, owner: string): Promise<SwapStages> {
  const env = createMockedSolanaJupiter(), wallet = createMockedSolanaWallet(), service = createJupiterService({ rpc: env.rpc, http: env.http, journalDir: await directory('jupiter'), provenance: 'MOCKED', executionEnabled: true, now: () => now.getTime() });
  env.fund(wallet.owner, 3_000_000_000n, { USDC: 100_000_000n });
  env.state.slot = at - 1;
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [], nodes: [createSolanaSwapNode('node-002', { network: 'Solana', from: sells, to: sells === 'SOL' ? 'USDC' : 'SOL', amount: sells === 'SOL' ? '0.1' : '10', slippage: '50' })] };
  const { id, review } = await service.simulate(workflow, wallet.owner), seen = async () => { const record = structuredClone(await service.load(id)); record.review.owner = owner; return stored('jupiter-swap', owner, record); }, SIMULATED = await seen();
  await service.review(id, review.commitment, workflow);
  const { unsignedTransaction } = await service.begin(id, wallet.owner, workflow), ASKED = await seen();
  await service.submit(id, wallet.sign(unsignedTransaction));
  const SENT = await seen();
  await service.observe(id);
  return { SIMULATED, ASKED, SENT, DONE: await seen() };
}

// ── Lending ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const EVM_OWNER: PositionWallet = { namespace: 'eip155', address: `0x${'2'.repeat(40)}` };
/** `apy`: in whole percent. */
export type Reserve = { readonly price: bigint; readonly apy?: bigint; readonly ltv?: number; readonly threshold?: number; readonly supplyCap?: bigint; readonly scaledSupply?: bigint;
  readonly liquidity?: bigint; readonly frozen?: boolean };
export type EvmAccount = { readonly reserves: Readonly<Record<string, Reserve>>; readonly positions?: Readonly<Record<string, AaveFixturePosition>>; readonly eMode?: bigint | null };
const reserveOf = (network: string, symbol: string) => AAVE_V3_MARKETS.find(market => market.chain === chainOf(network))!.reserves.find(item => item.symbol === symbol)!;
export const reserveKey = (network: string, symbol: string) => `${network}:${reserveOf(network, symbol).asset}`;
function fixtureReserve(decimals: number, { price, apy = 3n, ltv = 7_500, threshold = 7_800, supplyCap = 0n, scaledSupply, liquidity, frozen = false }: Reserve): AaveFixtureReserve {
  return { price, liquidityRate: apy * 10n ** 25n, scaledSupply: scaledSupply ?? 10n ** BigInt(decimals + 6), ...liquidity !== undefined ? { liquidity } : {},
    config: aaveReserveConfig({ ltvBps: ltv, liquidationThresholdBps: threshold, decimals, supplyCap, frozen }) };
}
const DISABLED = { kind: 'DISABLED', reason: 'YIELD_PROVIDER_OFF' } as const;
const OFF: YieldServiceDeps['provider'] = { mode: 'off', pools: async () => DISABLED, chart: async () => DISABLED, watch: () => {},
  health: () => ({ mode: 'off', status: 'DISABLED', code: 'YIELD_PROVIDER_OFF', retrievedAt: null, rows: null, dropped: null, failures: 0, pausedUntil: null }) };
/** The wallet of an EVM owner over the Aave V3 markets of some networks, every other network switched off. */
export function aaveWorld(networks: Partial<Record<EvmNetwork, EvmAccount>>, target: Partial<GuardianPrepareTarget> & { readonly network: EvmNetwork }): World {
  const market = async (chain: string, owner?: string): Promise<AaveMarketReservesResult> => {
    const network = networkIdentity(chain)!.key as EvmNetwork, account = networks[network];
    if (!account) return { ok: false, code: 'BASE_MAINNET_NOT_ENABLED' };
    const reserves = new Map(Object.entries(account.reserves).map(([symbol, reserve]) => { const { asset, decimals } = reserveOf(network, symbol); return [asset, fixtureReserve(decimals, reserve)]; }));
    const positions = new Map(Object.entries(account.positions ?? {}).map(([symbol, position]) => [reserveOf(network, symbol).asset, position]));
    const { rpc } = createAaveMarketFixture(chain, { reserves, account: { owner: EVM_OWNER.address, positions, ...account.eMode !== undefined ? { eMode: account.eMode } : {} } });
    return { ok: true, value: { ...await discoverAaveReserves(rpc, chain, owner), provenance: 'MOCKED' } };
  };
  const held = (network: string, { positions = {} }: EvmAccount): readonly Held[] => [{ symbol: 'ETH', address: null, decimals: 18, units: 10n ** 17n },
    ...Object.entries(positions).map(([symbol, { wallet = 0n }]) => { const { asset, decimals } = reserveOf(network, symbol); return { symbol, address: asset, decimals, units: wallet }; })];
  return { owner: EVM_OWNER, now: () => new Date(), target: { protocol: 'Aave V3', positionId: `${chainOf(target.network)}:Aave V3`, asset: null, ...target },
    seams: { engine: engineWith(() => []), prepareCatalogs: async () => true, feeCollected: false, aave: market, positions: async () => [],
      balances: async owner => portfolioOf(owner, Object.fromEntries(Object.entries(networks).map(([network, account]) => [network, held(network, account)]))),
      yields: createYieldService({ aave: chain => market(chain), solana: async () => ({ markets: [], unavailable: [] }), provider: OFF, liquidity: async () => false }) } };
}

const JUPITER_ACCOUNTS = new URL('../../../../packages/reference-compiler/test/fixtures/jupiter-lend-mainnet-accounts.json', import.meta.url);
const CAPTURED = JSON.parse(readFileSync(JUPITER_ACCOUNTS, 'utf8')) as { readonly capturedAt: string; readonly accounts: NonNullable<MockedJupiterLendOptions['seed']> };
/** The moment of the captured Kamino reserves: their own age limit makes a later price an old one, which FloFi does not read. */
const LENDING_NOW = new Date('2026-11-29T03:32:00.000Z');
type Amounts = Readonly<Record<string, bigint>>;
/** Every amount by its market's id. */
export type SolanaAccount = { readonly kamino?: readonly { readonly deposits: Amounts; readonly borrows?: Amounts }[]; /** Jupiter Lend Earn shares. */ readonly earn?: Amounts;
  /** One position of the SOL/USDC vault. */ readonly vault?: { readonly collateral: bigint; readonly debt: bigint };
  readonly sol?: bigint; readonly usdc?: bigint };
const market = (id: string) => [...KAMINO_LEND_MAINNET.markets, ...JUPITER_LEND_MAINNET.markets].find(item => item.id === id)!;
export type SolanaLendingWorld = World & { readonly scan: (protocol: SolanaLendingProtocol) => Promise<PositionScan>; /** The id of each position it lists. */ readonly keys: (protocol: SolanaLendingProtocol) => Promise<readonly string[]> };
/** A Solana wallet over the MOCKED Kamino Main Market and Jupiter Lend, seeded with mainnet account bytes. */
export function solanaLendingWorld({ kamino: obligations = [], earn = {}, vault, sol = 5_000_000_000n, usdc = 0n }: SolanaAccount): SolanaLendingWorld {
  const kamino = createMockedKaminoChain(), jupiter = createMockedJupiterLendChain({ seed: CAPTURED.accounts, nowSeconds: Math.floor(Date.parse(CAPTURED.capturedAt) / 1000) + 120 });
  const { owner: address } = createMockedSolanaWallet(), owner: PositionWallet = { namespace: 'solana', address };
  kamino.fundWallet(address, 500_000_000_000n);
  jupiter.fundWallet(address, 500_000_000_000n);
  obligations.forEach(({ deposits, borrows = {} }, id) => kamino.seedObligation(address, { id, deposits: Object.entries(deposits).map(([key, liquidity]) => ({ reserve: market(key).address, liquidity })),
    borrows: Object.entries(borrows).map(([key, amount]) => ({ reserve: market(key).address, amount })) }));
  for (const [id, shares] of Object.entries(earn)) { const item = market(id); if (item.product === 'JUPITER_EARN') jupiter.fundToken(address, item.fTokenMint, shares); }
  if (vault) jupiter.createPosition(address, 1, vault);
  const at = (protocol: SolanaLendingProtocol) => protocol === 'kamino-lend' ? { rpc: kamino.rpc, now: LENDING_NOW.getTime() } : { rpc: jupiter.rpc, now: Number(jupiter.state.now) * 1_000 };
  const markets = async (protocols: readonly SolanaLendingProtocol[]) => {
    const read = await Promise.all(protocols.map(async protocol => solanaLendingJson(await readSolanaLendingMarkets(at(protocol).rpc, [protocol], at(protocol).now, { provenance: 'MOCKED' }))));
    // The two captures are half an hour apart; the markets of both are read at one moment here.
    return { markets: read.flatMap(item => item.markets).map((item): SolanaLendingMarketView => ({ ...item, observedAt: LENDING_NOW.toISOString() })), unavailable: read.flatMap(item => item.unavailable ?? []) };
  };
  const scan = async (protocol: SolanaLendingProtocol) => {
    const found = solanaLendingJson(await discoverSolanaLendingPositions(at(protocol).rpc, address, [protocol], at(protocol).now));
    return solanaLendingPositionScan(protocol, address, { ...found, provenance: { [protocol]: 'MOCKED' } }, await markets([protocol]), { now: LENDING_NOW, hosted: false });
  };
  return { owner, now: () => LENDING_NOW, scan, keys: async protocol => [...new Set((await scan(protocol)).positions.map(item => lendingPositionKey(item.lending!.ref)))],
    target: { network: 'solana', protocol: null, positionId: null, asset: null },
    seams: { engine: engineWith(() => []), prepareCatalogs: async () => true, feeCollected: false, positions: async () => Promise.all([scan('kamino-lend'), scan('jupiter-lend')]), solanaMarkets: markets,
      balances: async who => portfolioOf(who, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units: sol }, { symbol: 'USDC', address: USDC.mint, decimals: 6, units: usdc },
        { symbol: 'USDT', address: USDT.mint, decimals: 6, units: 0n }] }),
      yields: createYieldService({ aave: async () => ({ ok: false, code: 'BASE_MAINNET_NOT_ENABLED' }), solana: markets, provider: OFF, liquidity: async () => false, now: () => LENDING_NOW.getTime() }) } };
}

// ── What a prepared command does ─────────────────────────────────────────────────────────────────────────────────────────────────────────
type Limit = { readonly kind: string; readonly quantity: { readonly amount: string; readonly asset: { readonly address: string } } };
export type DrawnStep = { readonly action: string; readonly chain: string; readonly protocols: readonly string[]; readonly pool: ReturnType<typeof readConcentratedLiquidity> | null;
  /** The most it takes of each token, by address; the coin of an EVM network has none. */ readonly takes: Readonly<Record<string, bigint>> };
function drawnStep(node: SemanticWorkflow['nodes'][number]): DrawnStep {
  const limits = (node.userConstraints as unknown as readonly Limit[]).filter(item => item.kind === 'MAXIMUM_INPUT');
  return { action: node.actionType, chain: node.chainId, protocols: node.adapterConstraints.protocols, pool: node.actionType === 'asset.liquidity.concentrated' ? readConcentratedLiquidity(node as never) : null,
    takes: Object.fromEntries(limits.map(({ quantity: { amount, asset } }) => [asset.address ?? 'native', BigInt(amount)])) };
}
/** The financial steps an empty Canvas holds after the command, read from its own nodes, and which step each one is paid by. */
export function drawnSteps(command: Command): { readonly steps: readonly DrawnStep[]; readonly paidBy: readonly (readonly [step: number, by: number])[] } {
  const workflow = onCanvas(command), nodes = workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  const sequence = nodes.length > 1 ? workflowSequence(workflow as never, item => lintWorkflow(item as never, reviewContextOf(item as never))) : null;
  return { steps: nodes.map(drawnStep), paidBy: sequence?.steps.flatMap(step => step.funding.map(({ fundedBy }) => [step.index, fundedBy] as const)) ?? [] };
}
/** A figure of a prepared workflow by its English label. */
export const figureOf = (result: GuardianPrepareResult, label: string) => (result.ok ? result.value.figures : result.figures ?? []).find(item => item.label.EN === label) ?? null;
export const codeOf = (result: GuardianPrepareResult) => result.ok ? 'OK' : result.code;
