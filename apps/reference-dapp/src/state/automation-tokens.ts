// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * What the Automations page and the Canvas card read about a token before an automation is created. Read-only, no wallet: FloFi's existing market
 * search and token research (CoinGecko, `app/market-intelligence-action.ts`), and the existing live quote (`/api/build-estimate`).
 *
 *   useTokenSearch     tokens by name, symbol or address on one network. Debounced and kept for a minute: every search spends one shared budget.
 *   useTokenFacts      the token's current reference price, read once per token.
 *   useTokenRoute      whether FloFi can prepare this exact swap now: the catalog identity (EVM) or the mint's program (Solana), then a live quote for the
 *                      same action. A quote here is a check, never the price of a later proposal, and it authorizes nothing.
 */
import { useEffect, useMemo, useState } from 'react';
import { hashArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { discoverMarketAction, researchTokenAction } from '../app/market-intelligence-action';
import { routeStrategy, type RouteAction } from '../automations/assets';
import { swapAssetLabel } from '../automations/explain';
import { addressKind, automationToken, CATALOG_UNREAD, tokenNetwork, type AutomationToken, type TokenNetwork } from '../domain/automation-token';
import { officialCatalogLoaded } from '../domain/asset-catalogs';
import { buildEstimateFailureMessage, estimateMatchesNode, BUILD_ESTIMATE_TIMEOUT_MS, type BuildEstimateResult } from '../domain/build-estimate';
import { solanaDisplayAsset } from '../domain/solana-asset-catalog';
import { marketTokenKey } from '../automations/trigger';
import { unreadIdentity } from '../domain/market-intelligence-chat';
import type { MintProgram } from '../domain/market-token-program';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { ensureNetworkCatalog } from './asset-catalog-store';
import { quoteSnapshot } from './build-estimate';

/** Typing settles for this long before a search is sent, so a name costs one search and not one per letter. */
export const TOKEN_SEARCH_DEBOUNCE_MS = 450;
/** The same wait before a live route is asked for the amount being typed. */
export const TOKEN_ROUTE_DEBOUNCE_MS = 450;
const SEARCH_TTL_MS = 60_000, FACTS_TTL_MS = 60_000, CACHE_LIMIT = 40, QUERY_MAX = 60;

export type TokenMatch = { readonly token: AutomationToken; readonly name: string | null; readonly liquidityUsd: number | null };
export type TokenFacts = { readonly priceUsd: number | null; readonly stale: boolean; readonly retrievedAt: string };
type Cached<T> = { readonly at: number; readonly value: Promise<T> };
const searches = new Map<string, Cached<readonly TokenMatch[]>>(), facts = new Map<string, Cached<Research>>();
/** The token program of each Solana mint the server read on chain, as search and research reported it. */
const programs = new Map<string, MintProgram>();
export const unsupportedSwapMint = (mint: string) => programs.get(mint) === 'TOKEN_2022' || solanaDisplayAsset(mint)?.program === 'TOKEN_2022';
/** Test seam: forget everything read in this page. */
export function resetAutomationTokens(): void { searches.clear(); facts.clear(); programs.clear(); }
/** One read per key while it is fresh; a failed read is forgotten so the next one asks again. */
function once<T>(cache: Map<string, Cached<T>>, key: string, ttl: number, read: () => Promise<T>): Promise<T> {
  const known = cache.get(key);
  if (known && Date.now() - known.at < ttl) return known.value;
  const value = read(), entry = { at: Date.now(), value };
  cache.delete(key); cache.set(key, entry);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  value.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
  return value;
}
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'MARKET_DATA_UNAVAILABLE';

type Research = { readonly match: TokenMatch | null; readonly facts: TokenFacts };
/** One exact token: its identity as CoinGecko states it, its reference price and, on Solana, its program. */
function research(network: TokenNetwork, address: string): Promise<Research> {
  const chain = tokenNetwork(network)!.chain;
  return once(facts, `${network}:${address}`, FACTS_TTL_MS, async () => {
    const result = await researchTokenAction(address, chain);
    if (!result.ok) throw new Error(result.code);
    if (!('research' in result.value)) throw new Error('MARKET_TOKEN_NOT_FOUND');
    const { research: found, program } = result.value;
    if (found.identity.chain !== chain || found.identity.address !== address) throw new Error('MARKET_DATA_INVALID_RESPONSE');
    if (program) programs.set(address, program);
    const token = automationToken(network, { address, symbol: found.token?.symbol ?? null, decimals: found.token?.decimals ?? null });
    // Another part of the research can answer while the token's own reads failed: that is a failure to ask, never "no such token".
    const unread = token ? null : unreadIdentity(found);
    if (unread) throw new Error(unread);
    return { match: token && { token, name: found.token?.name ?? null, liquidityUsd: null }, facts: { priceUsd: found.market?.priceUsd ?? null, stale: found.stale, retrievedAt: found.retrievedAt } };
  });
}
async function search(network: TokenNetwork, query: string): Promise<readonly TokenMatch[]> {
  const kind = addressKind(query), chain = tokenNetwork(network)!.chain;
  // An exact address names one token: it is read by that address, never matched by a name that resembles it.
  if (kind) {
    const address = kind === 'EVM' ? query.toLowerCase() : query;
    const { match } = await research(network, address);
    return match ? [match] : [];
  }
  const result = await discoverMarketAction({ chain, mode: 'search', query });
  if (!result.ok) throw new Error(result.code);
  return result.value.rows.flatMap(row => {
    if ((row.token.chain ?? tokenNetwork('solana')!.chain) !== chain) return [];
    const token = automationToken(network, row.token);
    if (token && row.token.program) programs.set(token.mint, row.token.program);
    return token ? [{ token, name: row.token.name, liquidityUsd: row.liquidityUsd }] : [];
  });
}

export type TokenSearch = { readonly status: 'idle' | 'loading' | 'ready' } & { readonly matches: readonly TokenMatch[]; readonly code: null }
  | { readonly status: 'unavailable'; readonly matches: readonly TokenMatch[]; readonly code: string };
/** The tokens of one network that match what the person typed; nothing is chosen for them. `retry` asks again after a failure. */
export function useTokenSearch(network: TokenNetwork, typed: string): TokenSearch & { readonly retry: () => void } {
  // The official catalog gives a listed EVM contract its own symbol; a search works without it.
  const chain = tokenNetwork(network)!.chain, query = typed.trim().slice(0, QUERY_MAX);
  const usable = query.length >= 2 && !(addressKind(query) === 'EVM' && network === 'solana') && !(addressKind(query) === 'SOLANA' && network !== 'solana');
  const key = `${network}|${addressKind(query) ? query : query.toLowerCase()}`;
  const [attempt, setAttempt] = useState(0), [read, setRead] = useState<{ readonly key: string; readonly state: TokenSearch } | null>(null);
  useEffect(() => { if (network !== 'solana') void ensureNetworkCatalog(false, chain); }, [network, chain]);
  useEffect(() => {
    if (!usable) return;
    let live = true;
    const timer = setTimeout(() => {
      void once(searches, key, SEARCH_TTL_MS, () => search(network, query)).then(
        matches => { if (live) setRead({ key, state: { status: 'ready', matches, code: null } }); },
        cause => { if (live) setRead({ key, state: codeOf(cause) === 'MARKET_TOKEN_NOT_FOUND' ? { status: 'ready', matches: [], code: null } : { status: 'unavailable', matches: [], code: codeOf(cause) } }); });
    }, TOKEN_SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [usable, key, attempt]);
  const state: TokenSearch = !usable ? { status: 'idle', matches: [], code: null } : read?.key === key ? read.state : { status: 'loading', matches: [], code: null };
  return { ...state, retry: () => { setRead(null); setAttempt(n => n + 1); } };
}

/** The chosen token's current CoinGecko reference price, or null while it is read or when it cannot be. */
export function useTokenFacts(token: AutomationToken | null): TokenFacts | null {
  const key = token ? `${token.network}:${token.mint}` : null, [read, setRead] = useState<{ readonly key: string; readonly facts: TokenFacts } | null>(null);
  useEffect(() => {
    if (!token || !key) return;
    let live = true;
    void research(token.network, token.mint).then(result => { if (live) setRead({ key, facts: result.facts }); }, () => undefined);
    return () => { live = false; };
  }, [key]);
  return read && read.key === key ? read.facts : null;
}

export type TokenRouteState = { readonly status: 'idle' } | { readonly status: 'checking' } | { readonly status: 'ready'; readonly expected: string; readonly symbol: string }
  /** `text`: an EN catalog message. `temporary`: FloFi could not ask, which says nothing about the route itself. */
  | { readonly status: 'unavailable'; readonly code: string; readonly text: string; readonly temporary: boolean };
const PROGRAM_UNREAD = 'FloFi could not verify this token on Solana. Try again.',
  TOKEN_2022 = 'FloFi cannot swap Token-2022 tokens on Solana yet.', UNLISTED = 'FloFi cannot swap this token: its network\'s official swap catalog does not list it.';
/** A provider answer about this pair and amount (anything else is a failure to ask). */
const ANSWERED = /NO_POOL|NO_ROUTE|LIQUIDITY|POOL_UNUSABLE|BELOW_MINIMUM|AMOUNT_TOO_LOW|ABOVE_MAXIMUM|AMOUNT_TOO_HIGH|NOT_ENABLED|^STOCK_TOKEN_NOT_/;
const refused = (code: string, text: string, temporary: boolean): TokenRouteState => ({ status: 'unavailable', code, text, temporary });

type TokenAction = Extract<RouteAction, { readonly asset: 'TOKEN' }>;
/** One check of the exact action: identity first, then the live quote of the workflow the engine itself composes for it. */
export async function checkTokenRoute(action: TokenAction, signal: AbortSignal): Promise<TokenRouteState> {
  const { token } = action, chain = tokenNetwork(token.network)!.chain;
  if (token.network === 'solana') {
    const listed = solanaDisplayAsset(token.mint);
    if (listed) programs.set(token.mint, listed.program ?? 'SPL_TOKEN');
    if (!programs.has(token.mint)) await research('solana', token.mint).catch(() => undefined);
    const program = programs.get(token.mint);
    if (program === 'TOKEN_2022') return refused('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE', TOKEN_2022, false);
    // Asked again on "Try again", instead of answering from the research that lacked it.
    if (!program) facts.delete(`solana:${token.mint}`);
    if (!program) return refused('MINT_PROGRAM_UNAVAILABLE', PROGRAM_UNREAD, true);
  }
  let strategy = routeStrategy(action);
  if (!strategy.ok && token.network !== 'solana') {
    await ensureNetworkCatalog(true, chain);
    strategy = routeStrategy(action);
    if (!strategy.ok && !officialCatalogLoaded(chain)) return refused('ASSET_CATALOG_UNAVAILABLE', CATALOG_UNREAD, true);
  }
  if (!strategy.ok) return refused(strategy.code, UNLISTED, false);
  const composed = composeWorkflowBound(strategy.strategy, undefined);
  const workflow = composed.ok ? composed.steps[0]!.workflow as SemanticWorkflow : null, node = workflow?.nodes.find(item => !item.actionType.startsWith('mock-'));
  const snapshot = workflow && node ? quoteSnapshot(workflow, node.nodeId) : undefined;
  if (!snapshot || !node) return refused('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE', UNLISTED, false);
  let result: BuildEstimateResult;
  try {
    const response = await fetch('/api/build-estimate', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflow: snapshot, nodeId: node.nodeId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(BUILD_ESTIMATE_TIMEOUT_MS)]) });
    result = await response.json() as BuildEstimateResult;
  } catch { result = { ok: false, code: 'ESTIMATE_REQUEST_FAILED' }; }
  if (!result.ok) return refused(result.code, buildEstimateFailureMessage(result.code), !ANSWERED.test(result.code));
  const hash = hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(snapshot)));
  if (result.estimate.workflowHash !== hash || result.estimate.nodeId !== node.nodeId || result.estimate.chain !== chain || !estimateMatchesNode(result.estimate, snapshot, node.nodeId))
    return refused('ESTIMATE_RESPONSE_MISMATCH', buildEstimateFailureMessage('ESTIMATE_RESPONSE_MISMATCH'), true);
  return { status: 'ready', expected: result.estimate.expected, symbol: swapAssetLabel(result.estimate.symbol, token, action.side === 'BUY') };
}
const IDLE: TokenRouteState = Object.freeze({ status: 'idle' }), CHECKING: TokenRouteState = Object.freeze({ status: 'checking' });
const AMOUNT = /^(0|[1-9][0-9]{0,29})(\.[0-9]{1,18})?$/;
/** The live route of this token action, checked again whenever its token, side, amount or price difference changes; `idle` until its amount is valid. */
export function useTokenRoute(action: TokenAction | null): TokenRouteState & { readonly retry: () => void } {
  const usable = action && AMOUNT.test(action.amount) && /[1-9]/.test(action.amount) && Number.isInteger(action.slippageBps) && action.slippageBps >= 0;
  const key = usable ? JSON.stringify([action.network, marketTokenKey(action.token), action.token.decimals, action.side, action.amount, action.slippageBps]) : null;
  const [attempt, setAttempt] = useState(0), [read, setRead] = useState<{ readonly key: string; readonly state: TokenRouteState } | null>(null);
  useEffect(() => {
    if (!key || !action) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkTokenRoute(action, controller.signal).then(state => { if (!controller.signal.aborted) setRead({ key, state }); },
        () => { if (!controller.signal.aborted) setRead({ key, state: refused('ESTIMATE_REQUEST_FAILED', buildEstimateFailureMessage('ESTIMATE_REQUEST_FAILED'), true) }); });
    }, TOKEN_ROUTE_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, attempt]);
  const state = !key ? IDLE : read?.key === key ? read.state : CHECKING;
  return useMemo(() => ({ ...state, retry: () => { setRead(null); setAttempt(n => n + 1); } }), [state]);
}
