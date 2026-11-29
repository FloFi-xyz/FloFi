// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one shared live market read per Solana lending protocol (Kamino Lend, Jupiter Lend) for every card
 * and form on the page, through the shared server read (`readSolanaLendingMarketsAction` → `solanaLendingMarketsRead`). Mirrors the Aave card
 * read (`aave-reserve-reads.ts`): a successful read is reused for 30 s, a failure is never cached, and `forgetSolanaLendingMarkets()` — called
 * when an owner's Solana lending step executes — drops every read and makes mounted readers read again. Advisory only: nothing here is a quote,
 * an unread fact stays unread (never zero), and Simulate re-reads every fact it relies on and refuses fail-closed.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { readSolanaLendingMarketsAction } from '../app/solana-lending-action';
import { isSolanaLendingProtocol, type SolanaLendingProtocolId } from '../domain/solana-lending-authoring';

export type SolanaLendingMarketsRead = {
  /** The protocol's market views (MOCKED or PUBLIC_READ_ONLY, as labelled by each view), or null when the protocol could not be read. */
  readonly markets: readonly SolanaLendingMarketView[] | null; readonly failed: boolean;
  /** The closed reason the read failed (e.g. `KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED`, `JUPITER_LEND_SERVICE_UNAVAILABLE`), or null. */
  readonly code: string | null };
const READS = new Map<string, { readonly at: number; readonly read: Promise<SolanaLendingMarketsRead> }>();
const READ_TTL_MS = 30_000;
let generation = 0;
const listeners = new Set<() => void>();
const CODE = /^[A-Z][A-Z0-9_]{2,96}$/;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A market view of `protocol` with the identity fields every reader relies on; anything else is dropped, never repaired. */
function marketView(value: unknown, protocol: SolanaLendingProtocolId): value is SolanaLendingMarketView {
  return record(value) && value.protocol === protocol && typeof value.marketId === 'string' && typeof value.market === 'string' && record(value.asset) &&
    typeof value.asset.mint === 'string' && Number.isSafeInteger(value.asset.decimals) && Array.isArray(value.operations) && (value.status === 'ACTIVE' || value.status === 'UNAVAILABLE') &&
    (value.provenance === 'MOCKED' || value.provenance === 'PUBLIC_READ_ONLY');
}
/**
 * The server read's answer for one protocol: `{ markets, unavailable }` (or the same inside `{ ok: true, value }`); `{ ok: false, code }` and a
 * protocol listed as unavailable are failures with their code.
 */
export function solanaLendingMarketsOf(result: unknown, protocol: SolanaLendingProtocolId): SolanaLendingMarketsRead {
  const body = record(result) && result.ok === true && 'value' in result ? result.value : result;
  if (record(result) && result.ok === false) return { markets: null, failed: true, code: typeof result.code === 'string' && CODE.test(result.code) ? result.code : null };
  if (!record(body) || !Array.isArray(body.markets)) return { markets: null, failed: true, code: null };
  const unavailable = Array.isArray(body.unavailable) ? body.unavailable.find(item => record(item) && item.protocol === protocol) : undefined;
  if (unavailable) return { markets: null, failed: true, code: record(unavailable) && typeof unavailable.reason === 'string' && CODE.test(unavailable.reason) ? unavailable.reason : null };
  return { markets: body.markets.filter((view): view is SolanaLendingMarketView => marketView(view, protocol)), failed: false, code: null };
}
export function readSolanaLendingMarkets(protocol: SolanaLendingProtocolId, fresh: boolean): Promise<SolanaLendingMarketsRead> {
  const cached = READS.get(protocol);
  if (!fresh && cached && Date.now() - cached.at < READ_TTL_MS) return cached.read;
  const read = Promise.resolve().then(() => readSolanaLendingMarketsAction([protocol])).then(result => solanaLendingMarketsOf(result, protocol),
    (cause: unknown) => ({ markets: null, failed: true, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : null }));
  READS.set(protocol, { at: Date.now(), read });
  void read.then(result => { if (result.failed && READS.get(protocol)?.read === read) READS.delete(protocol); });
  return read;
}
/** Drops every shared read and tells mounted readers to read again (after the owner's own Solana lending transaction). */
export function forgetSolanaLendingMarkets(): void {
  READS.clear(); generation += 1;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** The current read generation: it changes whenever the shared reads are forgotten. */
export function useSolanaLendingReadGeneration(): number { return useSyncExternalStore(subscribe, () => generation, () => 0); }
export type SolanaLendingMarketsState = SolanaLendingMarketsRead & { readonly loading: boolean; retry(): void };
/**
 * The live markets of one Solana lending protocol (null for anything that is not a Solana lending protocol: an Aave card never reads here). `fresh`:
 * the first read of this mount bypasses the shared 30 s reuse (a picker the owner just opened), and the answer is shared with every other reader.
 */
export function useSolanaLendingMarkets(protocol: string | null | undefined, enabled = true, fresh = false): SolanaLendingMarketsState | null {
  const known = isSolanaLendingProtocol(protocol) ? protocol : null;
  const [state, setState] = useState<{ key: string; round: string } & SolanaLendingMarketsRead | null>(null);
  const [attempt, setAttempt] = useState(0);
  const generationNow = useSolanaLendingReadGeneration(), round = `${attempt}:${generationNow}`;
  useEffect(() => {
    if (!known || !enabled) return;
    let live = true;
    readSolanaLendingMarkets(known, fresh || attempt > 0).then(result => { if (live) setState({ key: known, round, ...result }); });
    return () => { live = false; };
  }, [known, enabled, attempt, round, fresh]);
  if (!known) return null;
  const current = state?.key === known && state.round === round ? state : null;
  return { markets: current?.markets ?? null, failed: current?.failed ?? false, code: current?.code ?? null, loading: !current, retry: () => setAttempt(value => value + 1) };
}
