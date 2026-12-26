// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05, P07): what was asked of an allocation in a chat without wallets (Telegram), handed to FloFi's own chat. The link opens the answer there, with its buttons: it prepares, creates
 * and signs nothing by itself. Like every link of FloFi's it is a fragment, which a browser sends to no server, and it holds the target the person wrote and nothing of what they have.
 *
 * Anyone can write such a link. It is read by the closed reader of the ask itself, in one spelling only, and a token in it keeps no symbol of its own: its address is what the page shows unless an official list names it.
 */
import { networkIdentity } from './network-registry.ts';
import { exactCatalogSymbol } from './asset-catalogs.ts';
import { allocationAskOf, type AllocationAsk } from './allocation-ask.ts';
import { HANDOFF_MAX } from './automation-link.ts';

const FRAGMENT = '#allocation=', PAGE = '/app';
const encode = (value: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function decode(text: string): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)))); } catch { return null; }
}
/** The ask without a name anybody could give to another token. */
const named = (ask: AllocationAsk): AllocationAsk => ({ ...ask, target: ask.target.map(item => item.token ? { token: { ...item.token, symbol: exactCatalogSymbol(networkIdentity(item.token.network)?.chain ?? '', item.token.mint, item.token.decimals) }, bps: item.bps } : item) });
/** The page this ask opens, in the one spelling the reader takes, or null when it does not fit in a link. */
export function allocationLinkPath(ask: AllocationAsk): string | null {
  const own = { ...ask, target: ask.target.map(item => item.token ? { token: { network: item.token.network, mint: item.token.mint, decimals: item.token.decimals, symbol: null }, bps: item.bps } : item) }, path = `${PAGE}${FRAGMENT}${encode({ v: 1, ask: own })}`;
  return path.length <= HANDOFF_MAX ? path : null;
}
/** What a link asks for (`window.location.hash`), or null for anything FloFi does not write. */
export function readAllocationLink(hash: string): AllocationAsk | null {
  if (!hash.startsWith(FRAGMENT) || hash.length > HANDOFF_MAX) return null;
  const value = decode(hash.slice(FRAGMENT.length)) as { readonly v?: unknown; readonly ask?: unknown } | null, ask = value?.v === 1 ? allocationAskOf(value.ask) : null;
  return ask && allocationLinkPath(ask) === `${PAGE}${hash}` ? named(ask) : null;
}
export const isAllocationLink = (path: string): boolean => path.startsWith(PAGE + FRAGMENT) && readAllocationLink(path.slice(PAGE.length)) !== null;
