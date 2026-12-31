// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: a wallet's Meteora DLMM positions in the pool FloFi registers. A DLMM position has no NFT: it is an account
 * that names its owner, so it is found by one owner-scoped program read (`meteoraPositionsQuery`), the only form the transport allows. The amounts are worked
 * out from the pool's own bins at one slot: principal and fees apart, and the fees exact, not the last recorded ones.
 */
import { METEORA_DLMM_MAINNET_LIQUIDITY as PROFILE } from '@defi-workflow-engine/action-registry';
import { meteoraPriceOfBin, readMeteoraPositions, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { DefiPosition, PositionScan } from '../domain/defi-positions.ts';
import { liquidityPositionOperations, type LiquidityPositionManageability, type LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { positionRange } from '../domain/pool-range.ts';
import type { ValuePositionAsset } from './defi-positions-evm.ts';

export const METEORA_POSITION_LIMIT = 20;
const REASONS: Readonly<Record<string, Extract<LiquidityPositionManageability, { ok: false }>['reason']>> = { ORCA_POSITION_AUTHORITY_MISMATCH: 'DELEGATED_POSITION', METEORA_POSITION_TOO_LONG: 'POSITION_TOO_LONG',
  METEORA_POSITION_LOCKED: 'POSITION_LOCKED', ORCA_POSITION_REWARDS_UNSUPPORTED: 'REWARDS_UNSUPPORTED', METEORA_POOL_REWARDS_UNSUPPORTED: 'REWARDS_UNSUPPORTED' };
export async function meteoraPositions(rpc: SolanaRpc, owner: string, now: Date, value: ValuePositionAsset): Promise<Pick<PositionScan, 'status' | 'positions' | 'observedAt'>> {
  await verifySolanaCluster(rpc, PROFILE.genesisHash);
  const read = await readMeteoraPositions(rpc, owner, PROFILE, METEORA_POSITION_LIMIT), { token0, token1 } = PROFILE, observedAt = now.toISOString();
  const token = (t: typeof token0 | typeof token1) => ({ symbol: t.symbol, address: t.mint, decimals: t.decimals });
  const positions = read.positions.flatMap(({ position, amounts, refusal, state }): DefiPosition[] => {
    const owed = [amounts.feeX.toString(), amounts.feeY.toString()] as const, empty = position.liquidity === '0';
    // Nothing in it and nothing owed: only its rent is left, as an emptied Orca position is not listed either.
    if (empty && owed.every(units => units === '0')) return [];
    const manageable: LiquidityPositionManageability = refusal === null ? { ok: true } : { ok: false, reason: REASONS[refusal] ?? 'POOL_NOT_VERIFIED' };
    const view: LiquidityPositionView = { ref: { protocol: 'METEORA', chain: PROFILE.chain, network: PROFILE.network, manager: PROFILE.programs.dlmm, pool: PROFILE.pool.address, positionId: position.address, owner },
      token0: token(token0), token1: token(token1), feeTier: PROFILE.feeTier, tickLower: position.tickLower, tickUpper: position.tickUpper, price: { base: token0.symbol, quote: token1.symbol },
      lowerPrice: meteoraPriceOfBin(position.tickLower, PROFILE), upperPrice: meteoraPriceOfBin(position.tickUpper, PROFILE), currentPrice: meteoraPriceOfBin(read.pool.activeBin, PROFILE), rangeState: state,
      liquidity: position.liquidity, principal: [amounts.amountX.toString(), amounts.amountY.toString()], recordedOwed: owed, collectable: manageable.ok ? owed : null, status: empty ? 'EMPTY' : 'OPEN', manageable,
      operations: liquidityPositionOperations({ manageable, liquidity: position.liquidity, recordedOwed: owed, collectable: owed }), observedAt, observedAtHeight: read.slot };
    return [{ id: position.address, type: 'LIQUIDITY', liquidity: view, pool: { range: positionRange(view, null), reserves: null },
      assets: [{ t: token0, units: amounts.amountX, fee: owed[0] }, { t: token1, units: amounts.amountY, fee: owed[1] }].map(({ t, units, fee }) =>
        value({ address: t.mint, decimals: t.decimals, symbol: t.symbol, units: units.toString(), ...fee !== '0' && { recordedOwedUnits: fee } })) }];
  });
  return { status: read.omitted ? 'PARTIAL' : 'COMPLETE', positions, observedAt };
}
