// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): what went into a pool position when its owner opened it through FloFi, for the one comparison that needs it: what the position holds now against having
 * kept those tokens (impermanent loss). Read from the durable record of the run that opened it, which is the only place an exact amount comes from: never a quote, a guess from the range, or a price.
 *
 * A record counts only when all of it says so: the run's format, the owner, the network, a reconciled verdict with its evidence, the position it made, and both amounts. A position opened anywhere else has
 * no benchmark here, and neither has one whose liquidity changed since (`impermanentLoss`): then nobody can say what it is to be compared with.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';

/** Base units of each token, in the pool's own order. */
export type PositionOpening = { readonly liquidity: string; readonly amounts: readonly [string, string]; readonly tokens: readonly [string, string]; /** ISO. */ readonly openedAt: string | null };
/** By the id a portfolio snapshot gives the position: `<chain>:<protocol>:<token id or mint>`. */
export type PositionOpenings = { readonly ok: true; readonly byPosition: ReadonlyMap<string, PositionOpening> } | { readonly ok: false; readonly code: string };
export type OpeningReader = (owner: { readonly namespace: string; readonly address: string }) => Promise<PositionOpenings>;

type Raw = Readonly<Record<string, unknown>>;
const object = (value: unknown): Raw => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
const units = (value: unknown): string | null => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,77})$/.test(value) ? value : null;
const text = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 100 ? value : null;
const instant = (value: unknown): string | null => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
/** The position a run opened and what went into it, or null when the record is of anything else or does not prove it. */
export function readOpening(value: unknown, owner: string): { readonly id: string; readonly opening: PositionOpening } | null {
  const record = object(value), review = object(record.review);
  if (record.verdict !== 'RECONCILED' || record.error !== null || !record.evidence) return null;
  if (record.format === 'flofi.uniswap-liquidity-run.v1') {
    const position = object(record.position), [liquidity, amount0, amount1] = [position.liquidity, position.amount0, position.amount1].map(units), id = text(position.tokenId), { chainId } = review;
    const tokens = [object(review.token0).address, object(review.token1).address].map(text);
    if (record.owner !== owner || position.owner !== owner || !Number.isSafeInteger(chainId) || !id || !liquidity || !amount0 || !amount1 || !tokens[0] || !tokens[1]) return null;
    return { id: `eip155:${chainId as number}:Uniswap V3:${id}`, opening: { liquidity, amounts: [amount0, amount1], tokens: [tokens[0].toLowerCase(), tokens[1].toLowerCase()], openedAt: instant(object(record.evidence).observedAt) ?? instant(review.observedAt) } };
  }
  if (record.format !== 'gryloo.orca-liquidity-run.v1' || record.operation !== 'OPEN' || review.owner !== owner || review.chain !== ORCA.chain) return null;
  const seen = object(Array.isArray(record.observations) ? record.observations.at(-1) : null), effects = object(seen.effects), mint = text(record.positionMint);
  const [a, b, liquidity] = [effects.depositedA, effects.depositedB, object(review.operationPlan).liquidityDelta].map(units);
  if (seen.verdict !== 'RECONCILED' || seen.transactionFailed !== false || !mint || !a || !b || !liquidity) return null;
  return { id: `${ORCA.chain}:Orca Whirlpools:${mint}`, opening: { liquidity, amounts: [a, b], tokens: [ORCA.pool.tokenMintA, ORCA.pool.tokenMintB], openedAt: instant(review.observedAt) } };
}

/** The newest runs looked at. A position opened before them has no benchmark, which is said, never taken for another. */
const LOOKED_AT = 100, FLOWS: readonly string[] = ['ethereum-liquidity', 'base-liquidity', 'arbitrum-liquidity', 'robinhood-liquidity', 'orca-liquidity-mainnet'];
/** Every opening one owner's own runs prove. SELECTs only, of this owner's runs alone. */
export async function openingsOf(db: Queryable, tenantId: string, { namespace, address }: { readonly namespace: string; readonly address: string }): Promise<PositionOpenings> {
  if (namespace !== 'eip155' && namespace !== 'solana') return { ok: true, byPosition: new Map() };
  try {
    const { rows } = await db.query<{ record: unknown }>(`SELECT split_part(convert_from(s.bytes, 'UTF8'), E'\\n', 1)::jsonb AS record FROM (
        SELECT tenant_id, namespace, log_name FROM execution_runs WHERE tenant_id = $1 AND owner_account = $2 AND flow = ANY($3::text[]) AND has_evidence ORDER BY created_at DESC LIMIT $4) r
      JOIN LATERAL (SELECT bytes FROM execution_log_segments WHERE tenant_id = r.tenant_id AND namespace = r.namespace AND name = r.log_name ORDER BY seq DESC LIMIT 1) s ON true`, [tenantId, address, [...FLOWS], LOOKED_AT]);
    // The oldest wins: a token id is minted once, so a second record of it could only be a copy.
    return { ok: true, byPosition: new Map(rows.flatMap(({ record }) => { const found = readOpening(record, address); return found ? [[found.id, found.opening] as const] : []; })) };
  } catch { return { ok: false, code: 'OPENINGS_UNAVAILABLE' }; }
}
