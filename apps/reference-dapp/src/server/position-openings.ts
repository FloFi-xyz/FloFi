// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): what went into a pool position when its owner opened it through FloFi, for the one comparison that needs it: what the position holds now against having
 * kept those tokens (impermanent loss). Read from the durable record of the run that opened it, which is the only place an exact amount comes from: never a quote, a guess from the range, or a price.
 *
 * A record counts only when all of it says so: the run's format, the owner, the network, a reconciled verdict with its evidence, the position it made, and both amounts. A position opened anywhere else has
 * no benchmark here, and neither has one whose liquidity changed since outside FloFi (`impermanentLoss`): then nobody can say what it is to be compared with.
 *
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02): what its owner took out of it through FloFi is in the same records, exactly. A part of the liquidity is the same part of both tokens that went in, so what is
 * left is compared with that share of them; and what each collection paid beyond principal is a fee the position earned, already realized. Collecting elsewhere leaves no trace here, so those fees are the least
 * it earned. Both hold only while every step fits the one before it: the run
 * says how much liquidity it removed and, on Uniswap, how much it left. A step that does not fit means that somebody changed the position elsewhere, and the opening is given as it was, which then no longer
 * matches the position.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';

/** Base units of each token, in the pool's own order. */
export type PositionOpening = { readonly liquidity: string; readonly amounts: readonly [string, string]; readonly tokens: readonly [string, string]; /** ISO. */ readonly openedAt: string | null;
  /** Fees FloFi's own runs collected since, in base units of each token: the least that were, because collecting elsewhere leaves the liquidity as it is. Present only when the records account for every change
   *  of the liquidity. */ readonly collected?: readonly [string, string];
  /** When the newest of those runs was settled (ISO). What was read of the position before that may still hold what the run collected. Null: a run that collected something does not say when. */ readonly changedAt?: string | null };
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

/** What a later run did to a position: the liquidity it took out (none, when it only collected), what was left where the run states it, and the fees it paid beyond principal. */
export type PositionChange = { readonly removed: string; readonly left: string | null; readonly fees: readonly [string, string]; /** Its block, where the run states it: runs are not always sent in the order they were made. */ readonly block: number | null;
  /** ISO. */ readonly at: string | null };
const settledAt = (evidence: Raw): string | null => instant(evidence.observedAt) ?? instant(object(evidence.bundle).observedAt);
const beyond = (collected: string, principal: string): string | null => { const fees = BigInt(collected) - BigInt(principal); return fees < 0n ? null : fees.toString(); };
export function readChange(value: unknown, owner: string): { readonly id: string; readonly change: PositionChange } | null {
  const record = object(value), review = object(record.review);
  if (record.verdict !== 'RECONCILED' || record.error !== null || !record.evidence) return null;
  if (record.format === 'flofi.uniswap-position-run.v1') {
    const result = object(record.result), [removed, principal0, principal1, collected0, collected1] = [result.liquidityRemoved, result.principal0, result.principal1, result.collected0, result.collected1].map(units), id = text(result.tokenId), { chainId } = review;
    if (record.owner !== owner || !Number.isSafeInteger(chainId) || !id || !removed || !principal0 || !principal1 || !collected0 || !collected1) return null;
    const fees = [beyond(collected0, principal0), beyond(collected1, principal1)] as const, left = result.burned === true ? '0' : units(result.liquidityAfter);
    return fees[0] === null || fees[1] === null || left === null ? null : { id: `eip155:${chainId as number}:Uniswap V3:${id}`, change: { removed, left, fees: [fees[0], fees[1]], block: Number.isSafeInteger(result.blockNumber) ? result.blockNumber as number : null, at: settledAt(object(record.evidence)) } };
  }
  if (record.format !== 'gryloo.orca-liquidity-run.v1' || !['COLLECT', 'DECREASE_PARTIAL', 'EXIT'].includes(String(record.operation)) || review.owner !== owner || review.chain !== ORCA.chain) return null;
  const seen = object(Array.isArray(record.observations) ? record.observations.at(-1) : null), effects = object(seen.effects), mint = text(record.positionMint) ?? text(object(review.accounts).positionMint);
  const [a, b] = [effects.collectedFeesA, effects.collectedFeesB].map(units), removed = record.operation === 'COLLECT' ? '0' : units(object(review.operationPlan).liquidityDelta);
  return seen.verdict !== 'RECONCILED' || seen.transactionFailed !== false || !mint || !a || !b || !removed ? null : { id: `${ORCA.chain}:Orca Whirlpools:${mint}`, change: { removed, left: null, fees: [a, b], block: Number.isSafeInteger(seen.slot) ? seen.slot as number : null, at: settledAt(object(record.evidence)) } };
}
/** The opening as what is left of it, after every change its owner's runs made, oldest first; as it was when one of them does not follow from the one before. */
export function openingAfter(opening: PositionOpening, changes: readonly PositionChange[]): PositionOpening {
  const whole = BigInt(opening.liquidity), ordered = changes.every(change => change.block !== null) ? changes.toSorted((a, b) => a.block! - b.block!) : changes;
  let left = whole; const collected: [bigint, bigint] = [0n, 0n];
  for (const { removed, left: stated, fees } of ordered) {
    left -= BigInt(removed);
    if (left < 0n || stated !== null && BigInt(stated) !== left) return opening;
    collected[0] += BigInt(fees[0]); collected[1] += BigInt(fees[1]);
  }
  if (whole === 0n) return opening;
  const share = (amount: string) => (BigInt(amount) * left / whole).toString();
  return { ...opening, liquidity: left.toString(), amounts: [share(opening.amounts[0]), share(opening.amounts[1])], collected: [collected[0].toString(), collected[1].toString()],
    ...ordered.length ? { changedAt: ordered.some(change => change.at === null) ? null : ordered.map(change => change.at!).toSorted().at(-1)! } : {} };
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
    const openings = new Map(rows.flatMap(({ record }) => { const found = readOpening(record, address); return found ? [[found.id, found.opening] as const] : []; }));
    // Every run after an opening is among the newest too, so no change FloFi made is missing here without its opening missing with it.
    const changes = rows.toReversed().flatMap(({ record }) => readChange(record, address) ?? []);
    return { ok: true, byPosition: new Map([...openings].map(([id, opening]) => [id, openingAfter(opening, changes.filter(item => item.id === id).map(item => item.change))])) };
  } catch { return { ok: false, code: 'OPENINGS_UNAVAILABLE' }; }
}
