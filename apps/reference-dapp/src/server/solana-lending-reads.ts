// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the ONE server read path of Solana lending data for every surface (Chat, Copilot, MCP, Telegram, the
 * Developer API, the Dashboard and the card pickers). No surface calls the compiler's chain reads itself.
 *
 *  - Each protocol is read through its own flow and that flow's mode: a cloud deployment asks its runtime (`kamino-lending` / `jupiter-lend`
 *    `markets` / `positions`, which applies the backend's gates); local development uses the same gates and transport as the flow. A flow that is
 *    off is reported unavailable with its DISABLED code; a read that fails or exceeds its time budget is unavailable with a closed reason code.
 *    Nothing is estimated, zero-filled or carried over from another protocol.
 *  - JSON-safe (every bigint becomes its decimal string) and bounded: 10 s per protocol read (headroom under the Dashboard's 12 s scan budget, so
 *    the read's own closed reason reaches the Dashboard instead of its generic timeout), results cached per protocol (and per owner for positions)
 *    with the Dashboard position cache policy (complete 30 s; partial or unavailable 5 s; concurrent reads shared; 200 entries). A protocol whose
 *    flow this deployment has switched off (the runtime's DISABLED answer, or an API from before this build that does not know the flow) is
 *    remembered for 60 s, so the pickers, Chat and Dashboard do not ask the runtime again on every read.
 *  - Within the budget, a local read's queued RPC calls carry the budget's signal: once it is spent they are dropped when their turn comes
 *    (never sent), so an abandoned read cannot keep the paced transport busy.
 *  - Read-only: nothing here simulates, signs or sends; MOCKED harness reads stay labelled MOCKED. Owner addresses are never logged.
 */
import { compareSolanaLendingMarkets, discoverSolanaLendingPositions, readSolanaLendingMarkets, solanaAddress, solanaLendingReasonOf,
  type SolanaLendingComparison, type SolanaLendingDiscovery, type SolanaLendingDiscoveryNotice, type SolanaLendingDiscoveredPosition, type SolanaLendingMarketView,
  type SolanaLendingMarketsRead, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_PROTOCOLS, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { currentBetaIdentity } from '../flight/beta-context.ts';
import { cloudFlow, flowRuntimeKind } from './flow-runtime.ts';
import { SOLANA_LENDING_DEPLOYMENT, solanaLendingMode, solanaLendingTransport } from './solana-lending-deployment.ts';

type Env = Readonly<Record<string, string | undefined>>;
type ReadProvenance = 'PUBLIC_READ_ONLY' | 'MOCKED';
export type SolanaLendingPositionsDiscovery = SolanaLendingDiscovery & {
  /** How each protocol that answered was read: a public mainnet-beta read, or the MOCKED loopback harness. */
  readonly provenance: Readonly<Partial<Record<SolanaLendingProtocol, ReadProvenance>>>;
  /**
   * When each protocol that answered was read (ISO time; the read may be served from the shared cache for up to 30 s, so a surface states this
   * time, never its own clock). Present only when at least one protocol answered.
   */
  readonly observedAt?: Readonly<Partial<Record<SolanaLendingProtocol, string>>> };
export type SolanaLendingComparisonRequest = { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint?: string;
  /** Raw units of the asset the owner intends to supply or borrow, as a decimal string (or bigint). */
  readonly amount?: string | bigint; readonly maxAgeSeconds?: number; readonly protocols?: readonly SolanaLendingProtocol[] };

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, UNITS = /^[1-9][0-9]{0,30}$/;
const CACHE_LIMIT = 200, COMPLETE_TTL_MS = 30_000, PARTIAL_TTL_MS = 5_000, DISABLED_TTL_MS = 60_000;
/** Each protocol read's budget: 2 s under the Dashboard's 12 s scan budget. A cloud call stops 500 ms earlier, so its own closed code arrives first. */
export const SOLANA_LENDING_READ_BUDGET_MS = 10_000;
const BUDGET_MS = SOLANA_LENDING_READ_BUDGET_MS, CLOUD_TIMEOUT_MS = BUDGET_MS - 500;
const closed = (value: unknown, fallback = 'SOLANA_LENDING_READ_FAILED') => typeof value === 'string' && CODE.test(value) ? value : fallback;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** A structured clone that keeps only JSON values: bigint → decimal string; functions, symbols and undefined dropped. */
export function solanaLendingJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, v: unknown) => typeof v === 'bigint' ? v.toString() : v)) as T;
}
const wanted = (protocols: readonly SolanaLendingProtocol[] | undefined) => {
  if (protocols !== undefined && (!Array.isArray(protocols) || protocols.some(p => !SOLANA_LENDING_PROTOCOLS.includes(p)))) throw new Error('SOLANA_LENDING_PROTOCOL_UNSUPPORTED');
  return SOLANA_LENDING_PROTOCOLS.filter(p => protocols === undefined || protocols.includes(p));
};

type Entry<T> = { read: Promise<T>; expires: number };
const CACHE = Symbol.for('flofi.solana-lending-reads');
const cache = (): Map<string, Entry<unknown>> => {
  const holder = globalThis as unknown as Record<symbol, Map<string, Entry<unknown>> | undefined>;
  return holder[CACHE] ??= new Map();
};
/** Shared, short-lived reads: an in-flight read is shared; a complete answer is kept 30 s, a partial or unavailable one 5 s; a rejected read is dropped. */
function cached<T>(key: string, complete: (value: T) => boolean, compute: () => Promise<T>): Promise<T> {
  const entries = cache(), now = Date.now(), existing = entries.get(key) as Entry<T> | undefined;
  if (existing && existing.expires > now) return existing.read;
  const entry: Entry<T> = { read: compute(), expires: now + BUDGET_MS };
  entries.set(key, entry as Entry<unknown>);
  void entry.read.then(value => { entry.expires = Date.now() + (complete(value) ? COMPLETE_TTL_MS : PARTIAL_TTL_MS); },
    () => { if (entries.get(key) === entry) entries.delete(key); });
  while (entries.size > CACHE_LIMIT) entries.delete(entries.keys().next().value!);
  return entry.read;
}
/** Drop cached reads (all, or one owner's positions after an operation of theirs changed them). */
export function forgetSolanaLendingReads(owner?: string): void {
  const entries = cache();
  if (owner === undefined) { entries.clear(); return; }
  for (const key of [...entries.keys()]) if (key.startsWith('positions\0') && key.endsWith(`\0${owner}`)) entries.delete(key);
}
const SETTLED: ReadonlySet<unknown> = new Set(['RECONCILED', 'DIVERGENT', 'NOT_EXECUTED']);
/**
 * Call with the value a lending flow's `observe` answered (not on every `status` poll): once a run has settled (RECONCILED, DIVERGENT or NOT_EXECUTED), its
 * owner's cached positions and its protocol's cached markets are dropped, so the Dashboard, card picker and Chat never offer Repay or Withdraw
 * against the position as it was before. Anything else (a pending run, a refusal, malformed data) changes nothing. Returns whether it forgot.
 */
export function forgetSolanaLendingReadsAfter(value: unknown): boolean {
  if (!isObject(value) || !SETTLED.has(value.verdict) || !SOLANA_LENDING_PROTOCOLS.includes(value.protocol as SolanaLendingProtocol) || !isObject(value.review)) return false;
  let owner: string;
  try { owner = solanaAddress(value.review.owner); } catch { return false; }
  forgetSolanaLendingReads(owner);
  const entries = cache();
  for (const key of [...entries.keys()]) if (key.startsWith(`markets\0${value.protocol as string}\0`)) entries.delete(key);
  return true;
}

/** The paced transport's optional per-call context (`createSolanaRpc`): a call whose signal has aborted is dropped when its turn comes. */
type PacedRpc = (method: string, params: readonly unknown[], context?: { readonly signal?: AbortSignal }) => Promise<unknown>;
/**
 * Rejects once the protocol's budget is spent; a local read starts no RPC call after it and its calls already queued on the paced transport are
 * dropped (the budget's signal travels with each call), a cloud read is aborted. The timer never outlives the read.
 */
function withBudget<T>(work: (rpcGuard: (rpc: SolanaRpc) => SolanaRpc, signal: AbortSignal) => Promise<T>): Promise<T> {
  const budget = new AbortController(), signal = budget.signal;
  const guard = (rpc: SolanaRpc): SolanaRpc => (method, params) => signal.aborted ? Promise.reject(new Error('SOLANA_LENDING_READ_TIMEOUT'))
    : (rpc as PacedRpc)(method, params, { signal });
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('SOLANA_LENDING_READ_TIMEOUT')); budget.abort(); }, BUDGET_MS);
    work(guard, signal).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
type Source = { readonly kind: 'cloud' } | { readonly kind: 'off'; readonly code: string } | { readonly kind: 'local'; readonly mode: 'live' | 'harness' };
/** Where a protocol is read in this deployment (the runtime kind decides: a cloud runtime serves its own flow; local mode reads directly). */
function sourceOf(protocol: SolanaLendingProtocol, env: Env): Source {
  if (flowRuntimeKind(env) !== 'local') return { kind: 'cloud' };
  const mode = solanaLendingMode(protocol, env);
  return mode === 'off' ? { kind: 'off', code: SOLANA_LENDING_DEPLOYMENT[protocol].disabledCode } : { kind: 'local', mode };
}
const sourceKey = (source: Source) => source.kind === 'local' ? `local-${source.mode}` : source.kind;
/**
 * A cloud runtime's answer that the protocol's flow is not served: its DISABLED code, or — during a deploy where the API predates this build —
 * `FLOW_NOT_FOUND` (an unknown flow reads as off, as the Dashboard's other scans treat a flow mode the runtime cannot report). Null otherwise.
 */
function disabledAnswer(protocol: SolanaLendingProtocol, code: string): string | null {
  const disabled = SOLANA_LENDING_DEPLOYMENT[protocol].disabledCode;
  return code === disabled || code === 'FLOW_NOT_FOUND' ? disabled : null;
}
const disabledKey = (protocol: SolanaLendingProtocol) => `disabled\0${protocol}`;
/** The DISABLED code remembered for this protocol (60 s), or null. */
function knownDisabled(protocol: SolanaLendingProtocol): string | null {
  const entry = cache().get(disabledKey(protocol)) as (Entry<string> & { code?: string }) | undefined;
  return entry && entry.expires > Date.now() && typeof entry.code === 'string' ? entry.code : null;
}
/** The closed code of a cloud refusal; a DISABLED (or deploy-skew FLOW_NOT_FOUND) answer is remembered 60 s and reported as the DISABLED code. */
function cloudRefusal(protocol: SolanaLendingProtocol, code: unknown): string {
  const value = closed(code), disabled = disabledAnswer(protocol, value);
  if (!disabled) return value;
  const entry = { read: Promise.resolve(disabled), expires: Date.now() + DISABLED_TTL_MS, code: disabled };
  cache().set(disabledKey(protocol), entry);
  return disabled;
}

// ---------------------------------------------------------------------------------------------------------------- markets
type ProtocolMarkets = { readonly markets: readonly SolanaLendingMarketView[]; readonly unavailable: SolanaLendingMarketsRead['unavailable'] };
/** Keep only this protocol's well-formed market views and closed reason codes (a cloud answer is data, never trusted for shape). */
function marketsOf(protocol: SolanaLendingProtocol, value: unknown): ProtocolMarkets {
  if (!isObject(value) || !Array.isArray(value.markets) || !Array.isArray(value.unavailable)) return { markets: [], unavailable: [{ protocol, reason: 'SOLANA_LENDING_READ_INVALID' }] };
  const markets = (value.markets as unknown[]).filter((m): m is SolanaLendingMarketView => isObject(m) && m.protocol === protocol && typeof m.marketId === 'string');
  const unavailable = (value.unavailable as unknown[]).filter(isObject).filter(u => u.protocol === protocol).map(u => ({ protocol, reason: closed(u.reason) }));
  return solanaLendingJson({ markets, unavailable });
}
function protocolMarkets(protocol: SolanaLendingProtocol, env: Env): Promise<ProtocolMarkets> {
  const source = sourceOf(protocol, env);
  if (source.kind === 'off') return Promise.resolve({ markets: [], unavailable: [{ protocol, reason: source.code }] });
  const disabled = source.kind === 'cloud' ? knownDisabled(protocol) : null;
  if (disabled) return Promise.resolve({ markets: [], unavailable: [{ protocol, reason: disabled }] });
  return cached(`markets\0${protocol}\0${sourceKey(source)}`, value => value.unavailable.length === 0, async () => {
    try {
      return await withBudget(async (guard, signal) => {
        if (source.kind === 'cloud') {
          const result = await cloudFlow<unknown>(SOLANA_LENDING_DEPLOYMENT[protocol].flow, 'markets', [], { env, timeoutMs: CLOUD_TIMEOUT_MS, maxAttempts: 1, signal });
          if (!result) return { markets: [], unavailable: [{ protocol, reason: 'SOLANA_LENDING_READ_FAILED' }] };
          return result.ok ? marketsOf(protocol, result.value) : { markets: [], unavailable: [{ protocol, reason: cloudRefusal(protocol, result.code) }] };
        }
        const { marketsRpc } = solanaLendingTransport(protocol, source.mode, env);
        return marketsOf(protocol, await readSolanaLendingMarkets(guard(marketsRpc), [protocol], Date.now(), { provenance: source.mode === 'harness' ? 'MOCKED' : 'PUBLIC_READ_ONLY' }));
      });
    } catch (cause) { return { markets: [], unavailable: [{ protocol, reason: solanaLendingReasonOf(cause) }] }; }
  });
}
/** Every pinned market of the requested protocols (default both) as the chain shows it now; each unreadable or disabled protocol is listed in `unavailable`. */
export async function solanaLendingMarketsRead(env: Env = process.env, protocols?: readonly SolanaLendingProtocol[]): Promise<SolanaLendingMarketsRead> {
  const reads = await Promise.all(wanted(protocols).map(protocol => protocolMarkets(protocol, env)));
  return solanaLendingJson({ markets: reads.flatMap(r => r.markets), unavailable: reads.flatMap(r => r.unavailable) });
}

// ---------------------------------------------------------------------------------------------------------------- positions
type ProtocolPositions = { readonly positions: readonly SolanaLendingDiscoveredPosition[]; readonly notices: readonly SolanaLendingDiscoveryNotice[];
  readonly provenance: ReadProvenance | null; readonly observedAt?: string; readonly kaminoDeposits?: SolanaLendingDiscovery['kaminoDeposits'] };
/** The accounts as they were read, or nothing when the answer is not one (an API from before this build has none). */
function depositsOf(value: unknown): ProtocolPositions['kaminoDeposits'] {
  if (!isObject(value) || !Array.isArray(value.accounts) || typeof value.complete !== 'boolean' || typeof value.opens !== 'boolean') return undefined;
  const accounts = (value.accounts as unknown[]).flatMap(item => isObject(item) && typeof item.obligation === 'string' && typeof item.usable === 'boolean' ? [{ obligation: item.obligation, usable: item.usable }] : []);
  return accounts.length === value.accounts.length ? { accounts, complete: value.complete, opens: value.opens } : undefined;
}
function positionsOf(protocol: SolanaLendingProtocol, value: unknown, fallback: ReadProvenance | null): ProtocolPositions {
  if (!isObject(value) || !Array.isArray(value.positions) || !Array.isArray(value.notices))
    return { positions: [], notices: [{ protocol, reason: 'SOLANA_LENDING_READ_INVALID', position: null }], provenance: null };
  const observedAt = new Date().toISOString();
  const positions = (value.positions as unknown[]).filter((p): p is SolanaLendingDiscoveredPosition => isObject(p) && p.protocol === protocol && isObject(p.view));
  const notices = (value.notices as unknown[]).filter(isObject).filter(n => n.protocol === protocol)
    .map(n => ({ protocol, reason: closed(n.reason), position: typeof n.position === 'string' ? n.position : null }));
  const provenance = value.provenance === 'MOCKED' || value.provenance === 'PUBLIC_READ_ONLY' ? value.provenance : fallback;
  const kaminoDeposits = protocol === 'kamino-lend' ? depositsOf(value.kaminoDeposits) : undefined;
  return solanaLendingJson({ positions, notices, provenance, observedAt, ...kaminoDeposits ? { kaminoDeposits } : {} });
}
/**
 * Whose authority a positions read carries. A cloud runtime checks (in beta mode) that the caller's proven beta account is bound to the owner it
 * asks about, so a cached cloud answer — or refusal — is shared only within that same account, never handed to another account within its 30 s.
 * The owner stays the key's last segment (`forgetSolanaLendingReads(owner)` drops every account's entry for it). Local reads have no such check.
 */
function callerScope(source: Source): string {
  if (source.kind !== 'cloud') return 'local';
  const identity = currentBetaIdentity();
  return identity ? `account:${identity.accountId}` : 'no-account';
}
function protocolPositions(protocol: SolanaLendingProtocol, env: Env, owner: string): Promise<ProtocolPositions> {
  const source = sourceOf(protocol, env);
  if (source.kind === 'off') return Promise.resolve({ positions: [], notices: [{ protocol, reason: source.code, position: null }], provenance: null });
  const disabled = source.kind === 'cloud' ? knownDisabled(protocol) : null;
  if (disabled) return Promise.resolve({ positions: [], notices: [{ protocol, reason: disabled, position: null }], provenance: null });
  return cached(`positions\0${protocol}\0${sourceKey(source)}\0${callerScope(source)}\0${owner}`, value => value.notices.length === 0 && value.kaminoDeposits?.complete !== false && !value.positions.some(({ view }) => view.model === 'KAMINO_OBLIGATION' && view.rewards?.ok === false), async () => {
    try {
      return await withBudget(async (guard, signal) => {
        if (source.kind === 'cloud') {
          const result = await cloudFlow<unknown>(SOLANA_LENDING_DEPLOYMENT[protocol].flow, 'positions', [owner], { env, timeoutMs: CLOUD_TIMEOUT_MS, maxAttempts: 1, signal });
          if (!result) return { positions: [], notices: [{ protocol, reason: 'SOLANA_LENDING_READ_FAILED', position: null }], provenance: null };
          return result.ok ? positionsOf(protocol, result.value, null)
            : { positions: [], notices: [{ protocol, reason: cloudRefusal(protocol, result.code), position: null }], provenance: null };
        }
        const { readRpc } = solanaLendingTransport(protocol, source.mode, env);
        return positionsOf(protocol, await discoverSolanaLendingPositions(guard(readRpc), owner, [protocol], Date.now()), source.mode === 'harness' ? 'MOCKED' : 'PUBLIC_READ_ONLY');
      });
    } catch (cause) { return { positions: [], notices: [{ protocol, reason: solanaLendingReasonOf(cause), position: null }], provenance: null }; }
  });
}
/** The owner's lending positions in every pinned market of each enabled protocol; `complete` is false whenever anything was skipped or unreadable. */
export async function solanaLendingPositionsRead(env: Env, ownerInput: string, protocols?: readonly SolanaLendingProtocol[]): Promise<SolanaLendingPositionsDiscovery> {
  let owner: string;
  try { owner = solanaAddress(ownerInput); } catch { throw new Error('SOLANA_LENDING_OWNER_INVALID'); }
  const list = wanted(protocols), reads = await Promise.all(list.map(protocol => protocolPositions(protocol, env, owner)));
  const provenance: Partial<Record<SolanaLendingProtocol, ReadProvenance>> = {}, observedAt: Partial<Record<SolanaLendingProtocol, string>> = {};
  reads.forEach((r, i) => { if (r.provenance) provenance[list[i]!] = r.provenance; if (r.observedAt) observedAt[list[i]!] = r.observedAt; });
  const notices = reads.flatMap(r => r.notices), kaminoDeposits = reads.find(r => r.kaminoDeposits)?.kaminoDeposits;
  return solanaLendingJson({ positions: reads.flatMap(r => r.positions), notices, complete: notices.length === 0, provenance,
    ...Object.keys(observedAt).length ? { observedAt } : {}, ...kaminoDeposits ? { kaminoDeposits } : {} });
}

// ---------------------------------------------------------------------------------------------------------------- comparison
/** The deterministic, explainable comparison (one stated rule, closed codes) over the markets read above. Refuses a malformed query. */
export async function solanaLendingComparisonRead(env: Env, query: SolanaLendingComparisonRequest): Promise<SolanaLendingComparison> {
  if (!isObject(query) || (query.operation !== 'supply' && query.operation !== 'borrow')) throw new Error('SOLANA_LENDING_COMPARISON_INVALID');
  let mint: string, collateralMint: string | undefined;
  try { mint = solanaAddress(query.mint); collateralMint = query.collateralMint === undefined ? undefined : solanaAddress(query.collateralMint); }
  catch { throw new Error('SOLANA_LENDING_COMPARISON_INVALID'); }
  const raw = typeof query.amount === 'bigint' ? query.amount.toString() : query.amount;
  if (raw !== undefined && (typeof raw !== 'string' || !UNITS.test(raw))) throw new Error('SOLANA_LENDING_COMPARISON_INVALID');
  if (query.maxAgeSeconds !== undefined && (!Number.isSafeInteger(query.maxAgeSeconds) || query.maxAgeSeconds < 1 || query.maxAgeSeconds > 3_600))
    throw new Error('SOLANA_LENDING_COMPARISON_INVALID');
  if (query.operation === 'supply' && collateralMint !== undefined) throw new Error('SOLANA_LENDING_COMPARISON_INVALID');
  const read = await solanaLendingMarketsRead(env, query.protocols);
  return solanaLendingJson(compareSolanaLendingMarkets(read, { operation: query.operation, mint, ...collateralMint ? { collateralMint } : {},
    ...raw ? { amount: BigInt(raw) } : {}, now: Date.now(), ...query.maxAgeSeconds ? { maxAgeSeconds: query.maxAgeSeconds } : {} }));
}
