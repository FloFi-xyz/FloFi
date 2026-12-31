// SPDX-License-Identifier: AGPL-3.0-only

import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as PROFILE } from '@defi-workflow-engine/action-registry';
import { decodeOrcaPosition, decodeRpcAccount, decodeSplTokenAccount, decodeToken2022Account, decodeWhirlpool, orcaLiquidityAmounts, orcaLiquidityTickArray, orcaPositionAddress, orcaPositionFees,
  orcaPositionTokenAccount, orcaPriceFromSqrtPrice, orcaSqrtPriceAtTick, readSolanaAccounts, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { liquidityPositionOperations, type LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { positionRange } from '../domain/pool-range.ts';
import { isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import type { DefiPosition, PositionScan } from '../domain/defi-positions.ts';
import type { ValuePositionAsset } from './defi-positions-evm.ts';

export const ORCA_POSITION_LIMIT = 40;
const TOKEN_ACCOUNT_LIMIT = 400;
/** The NFTs a wallet holds one of, which is what a pool position is proven by. One list serves every Solana pool protocol FloFi reads. */
export type PositionCertificates = { readonly candidates: readonly Stake[]; readonly partial: boolean; readonly slot: number; readonly chain: string; readonly network: string };
type Stake = { readonly tokenAccount: string; readonly mint: string; readonly program: string };
const programIds = [PROFILE.programs.token, PROFILE.programs.token2022] as const;
const invalid = () => new Error('POSITION_SOLANA_RPC_INVALID');

async function tokenCandidates(rpc: SolanaRpc, owner: string, program: string) {
  const result = await rpc('getTokenAccountsByOwner', [owner, { programId: program }, { encoding: 'base64', commitment: 'confirmed' }]) as {
    readonly value?: unknown; readonly context?: { readonly slot?: number };
  } | null;
  const slot = result?.context?.slot;
  if (!result || typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0 || !Array.isArray(result.value)) throw invalid();
  let partial = result.value.length > TOKEN_ACCOUNT_LIMIT;
  const candidates: Stake[] = [];
  for (const item of result.value.slice(0, TOKEN_ACCOUNT_LIMIT)) {
    try {
      if (!item || !isSolanaPublicKey(item.pubkey)) throw invalid();
      const account = decodeRpcAccount(item.account);
      if (!account || account.owner !== program) throw invalid();
      const token = decodeSplTokenAccount(account.data, program === PROFILE.programs.token2022);
      if (token.owner !== owner) throw invalid();
      if (token.state !== 0 && token.amount === 1n) candidates.push({ tokenAccount: item.pubkey, mint: token.mint, program });
    } catch { partial = true; }
  }
  return { candidates, partial, slot };
}

/** What the pool's own two vaults hold, or null when either was not what the pool names. */
function poolReserves(vaults: readonly (ReturnType<typeof decodeRpcAccount> | undefined)[]): readonly [string, string] | null {
  try {
    const [a, b] = [PROFILE.pool.tokenMintA, PROFILE.pool.tokenMintB].map((mint, i) => {
      const account = vaults[i], vault = account?.owner === PROFILE.programs.token ? decodeSplTokenAccount(account.data, false) : null;
      if (!vault || vault.mint !== mint) throw invalid();
      return vault.amount.toString();
    });
    return [a!, b!];
  } catch { return null; }
}
export async function positionCertificates(rpc: SolanaRpc, owner: string): Promise<PositionCertificates> {
  await verifySolanaCluster(rpc, PROFILE.genesisHash);
  const listed = await Promise.allSettled(programIds.map(program => tokenCandidates(rpc, owner, program)));
  const results = listed.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (!results.length) throw invalid();
  return { candidates: results.flatMap(result => result.candidates), partial: results.length !== programIds.length || results.some(result => result.partial),
    slot: Math.max(...results.map(result => result.slot)), chain: PROFILE.chain, network: PROFILE.network };
}
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: what collecting each of these positions would pay now. The program records fees only when a position is touched, so what it recorded is often nothing while
 * fees wait. The pool, the positions and the ticks at both edges are read at one slot; a position whose fees could not be worked out is left out, and stays known by what was recorded.
 */
async function orcaFees(rpc: SolanaRpc, minimumSlot: number, positions: readonly { readonly address: string; readonly tickLower: number; readonly tickUpper: number }[]): Promise<ReadonlyMap<string, readonly [string, string]>> {
  const found = new Map<string, readonly [string, string]>(), { address: pool, tickSpacing } = PROFILE.pool;
  if (!positions.length) return found;
  // One read holds up to 100 accounts: the pool, and three for each position.
  if (positions.length > 30) return new Map([...await orcaFees(rpc, minimumSlot, positions.slice(0, 30)), ...await orcaFees(rpc, minimumSlot, positions.slice(30))]);
  const arrays = positions.map(({ tickLower, tickUpper }) => [orcaLiquidityTickArray(pool, tickLower, tickSpacing), orcaLiquidityTickArray(pool, tickUpper, tickSpacing)] as const), keys = [...new Set([pool, ...positions.map(({ address }) => address), ...arrays.flat()])];
  try {
    const { accounts } = await readSolanaAccounts((method, params) => rpc(method, [params[0], { ...params[1] as object, minContextSlot: minimumSlot }]), keys), at = (key: string) => { const account = accounts[keys.indexOf(key)]; if (!account || account.owner !== PROFILE.programs.whirlpool) throw invalid(); return account.data; };
    for (const [i, { address }] of positions.entries()) {
      try { const [a, b] = orcaPositionFees(at(pool), at(address), at(arrays[i]![0]), at(arrays[i]![1]), tickSpacing); found.set(address, [a.toString(), b.toString()]); } catch { /* Known by what was recorded. */ }
    }
  } catch { /* The same, for all of them. */ }
  return found;
}
/** Standalone position certificates in this wallet on the registered pool. Bundled NFTs are outside this scan's scope. */
export async function orcaPositions(rpc: SolanaRpc, owner: string, now: Date, value: ValuePositionAsset, certificates?: PositionCertificates):
  Promise<Pick<PositionScan, 'status' | 'positions' | 'observedAt' | 'otherPools'>> {
  const { candidates, slot: minimumSlot, ...listed } = certificates ?? await positionCertificates(rpc, owner);
  let partial = listed.partial || candidates.length > ORCA_POSITION_LIMIT;
  if (!candidates.length) return { status: partial ? 'PARTIAL' : 'COMPLETE', positions: [], observedAt: now.toISOString() };
  // Scan bounded candidates, verify each certificate again at the same slot as its position and the pool.
  const selected = candidates.slice(0, ORCA_POSITION_LIMIT);
  const keys = [PROFILE.pool.address, ...selected.flatMap(candidate => [candidate.tokenAccount, orcaPositionAddress(candidate.mint)]), PROFILE.pool.tokenVaultA, PROFILE.pool.tokenVaultB];
  const snapshot = await readSolanaAccounts((method, params) => rpc(method, [params[0], { ...params[1] as object, minContextSlot: minimumSlot }]), keys);
  if (snapshot.slot < minimumSlot) throw invalid();
  const account = snapshot.accounts[0];
  if (!account || account.owner !== PROFILE.programs.whirlpool) throw invalid();
  const pool = decodeWhirlpool(PROFILE.pool.address, account.data, snapshot.slot);
  if (pool.whirlpoolsConfig !== PROFILE.whirlpoolsConfig || pool.tokenMintA !== PROFILE.pool.tokenMintA || pool.tokenMintB !== PROFILE.pool.tokenMintB ||
      pool.tokenVaultA !== PROFILE.pool.tokenVaultA || pool.tokenVaultB !== PROFILE.pool.tokenVaultB || pool.tickSpacing !== PROFILE.pool.tickSpacing ||
      pool.feeRate !== PROFILE.feeTier || BigInt(pool.sqrtPrice) <= 0n) throw invalid();
  let otherPools = false;
  const positions = new Map<string, DefiPosition>(), reserves = poolReserves(snapshot.accounts.slice(-2));
  for (const [index, candidate] of selected.entries()) {
    const positionAccount = snapshot.accounts[2 + index * 2];
    if (!positionAccount || positionAccount.owner !== PROFILE.programs.whirlpool) continue;
    try {
      const position = decodeOrcaPosition(keys[2 + index * 2]!, positionAccount.data);
      if (position.positionMint !== candidate.mint) throw invalid();
      // BUILD-FLOFI-DEFI-INTELLIGENCE-001: this scan values the registered pool only. A position holding something in any other Whirlpool was skipped in
      // silence, so the wallet was told its positions were complete: it is still not listed, and the scan now says it is partial. That lasts as long as the
      // position does and says nothing against the registered pool, so it is told apart from a certificate that was not read.
      if (position.whirlpool !== PROFILE.pool.address) {
        if (BigInt(position.liquidity) || position.feeOwedA !== '0' || position.feeOwedB !== '0') otherPools = true;
        continue;
      }
      const certificate = snapshot.accounts[1 + index * 2];
      if (!certificate || certificate.owner !== candidate.program) throw invalid();
      const token = decodeSplTokenAccount(certificate.data, candidate.program === PROFILE.programs.token2022);
      if (token.mint !== candidate.mint || token.owner !== owner || token.state === 0 || token.amount !== 1n ||
          position.tickLowerIndex >= position.tickUpperIndex) throw invalid();
      const liquidity = BigInt(position.liquidity);
      if (!liquidity && position.feeOwedA === '0' && position.feeOwedB === '0') continue;
      const amounts = orcaLiquidityAmounts({ tickCurrentIndex: pool.tickCurrentIndex, sqrtPrice: BigInt(pool.sqrtPrice) },
        position.tickLowerIndex, position.tickUpperIndex, liquidity, false);
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the verified engine manages a Token-2022 position token held in the owner's own associated account with no
      // delegate and no reward owed; any other holding is shown but not offered for management (the engine would refuse it at Review).
      const token2022 = candidate.program === PROFILE.programs.token2022;
      const delegated = token2022 && decodeToken2022Account(certificate.data).delegate !== null;
      const manageable = !token2022 || candidate.tokenAccount !== orcaPositionTokenAccount(owner, candidate.mint) ? { ok: false, reason: 'LEGACY_POSITION_TOKEN' } as const
        : delegated ? { ok: false, reason: 'DELEGATED_POSITION_TOKEN' } as const
          : position.rewardOwed.some(reward => reward !== '0') ? { ok: false, reason: 'REWARDS_UNSUPPORTED' } as const : { ok: true } as const;
      const recordedOwed = [position.feeOwedA, position.feeOwedB] as const;
      const price = (sqrt: bigint) => orcaPriceFromSqrtPrice(sqrt, PROFILE.token0.decimals, PROFILE.token1.decimals);
      const view: LiquidityPositionView = { ref: { protocol: 'ORCA', chain: PROFILE.chain, network: PROFILE.network, manager: PROFILE.programs.whirlpool,
          pool: PROFILE.pool.address, positionId: position.positionMint, owner },
        token0: { symbol: PROFILE.token0.symbol, address: PROFILE.token0.mint, decimals: PROFILE.token0.decimals },
        token1: { symbol: PROFILE.token1.symbol, address: PROFILE.token1.mint, decimals: PROFILE.token1.decimals },
        feeTier: PROFILE.feeTier, tickLower: position.tickLowerIndex, tickUpper: position.tickUpperIndex,
        // USDC per SOL, the orientation of FloFi's Orca Review.
        price: { base: PROFILE.token0.symbol, quote: PROFILE.token1.symbol },
        lowerPrice: price(orcaSqrtPriceAtTick(position.tickLowerIndex)), upperPrice: price(orcaSqrtPriceAtTick(position.tickUpperIndex)),
        currentPrice: price(BigInt(pool.sqrtPrice)), rangeState: amounts.state === 'IN_RANGE' ? 'IN_RANGE' : amounts.state === 'BELOW_RANGE' ? 'BELOW_RANGE' : 'ABOVE_RANGE',
        liquidity: liquidity.toString(), principal: [amounts.amount0.toString(), amounts.amount1.toString()], recordedOwed,
        // Read apart, with the ticks of its range (`orcaFees`).
        collectable: null, status: liquidity > 0n ? 'OPEN' : 'EMPTY', manageable,
        operations: liquidityPositionOperations({ manageable, liquidity: liquidity.toString(), recordedOwed, collectable: null }),
        observedAt: now.toISOString(), observedAtHeight: snapshot.slot };
      positions.set(position.positionMint, {
        id: position.positionMint, type: 'LIQUIDITY', liquidity: view, pool: { range: positionRange(view, null), reserves, ...pool.protocolFeeRate >= 0 && pool.protocolFeeRate <= 10_000 ? { lpFeeBps: 10_000 - pool.protocolFeeRate } : {} },
        assets: [{ token: PROFILE.token0, units: amounts.amount0, owed: position.feeOwedA }, { token: PROFILE.token1, units: amounts.amount1, owed: position.feeOwedB }]
          .map(({ token, units, owed }) => value({ address: token.mint, decimals: token.decimals, symbol: token.symbol, units: units.toString(),
            ...owed !== '0' && { recordedOwedUnits: owed } })),
      });
    } catch { partial = true; }
  }
  const views = [...positions.values()].flatMap(({ id, liquidity }) => liquidity && BigInt(liquidity.liquidity) > 0n ? [{ id, address: orcaPositionAddress(id), tickLower: liquidity.tickLower, tickUpper: liquidity.tickUpper }] : []), fees = await orcaFees(rpc, snapshot.slot, views);
  for (const { id, address } of views) {
    const position = positions.get(id)!, view = position.liquidity!, collectable = fees.get(address);
    if (collectable) positions.set(id, { ...position, liquidity: { ...view, collectable, operations: liquidityPositionOperations({ manageable: view.manageable, liquidity: view.liquidity, recordedOwed: view.recordedOwed, collectable }) } });
  }
  return { status: partial || otherPools ? 'PARTIAL' : 'COMPLETE', positions: [...positions.values()], observedAt: now.toISOString(), ...otherPools && !partial ? { otherPools } : {} };
}
