// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C07): an automation written in a chat that knows no wallet (Telegram), handed to the Automations form. The link opens the form filled in; it
 * creates nothing, and only the person's own Create does.
 *
 * It is a fragment (`#automation=`), which a browser never sends to a server, and never a query. It is not trusted when it is opened: a finished automation is read by the same
 * validation the server uses (`validateAutomationInput`), an unfinished one part by part, and anything else is no handoff at all. It never holds a wallet address, an asset or a
 * position of a wallet: those are left out and named (`choose`), for the person to choose from their own.
 *
 * Anyone can write such a link, and the person who opens it cannot tell. So it holds only what FloFi's chat writes: no limit or slippage above the usual one, no text that hides or reorders
 * itself, no token under the symbol of another one, and no name given to a market by whoever wrote the link. A token whose symbol no official list confirms opens by its address alone. The form
 * says that a link filled it in, never who wrote it.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { movedBy, validateAutomationInput, type AutomationInput } from '../automations/definition.ts';
import { daysOf, METRICS, type ConditionNode, type Metric } from '../automations/expression.ts';
import { validTimeZone } from '../automations/schedule.ts';
import type { MarketToken } from '../automations/trigger.ts';
import { resolveAssetReference } from './asset-catalogs.ts';
import { networkIdentity } from './network-registry.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';
import { inTimeZone, onOwnClock, OWN_CLOCK_ZONE, timeZoneOf } from './automation-zone.ts';
import { checkDraft, draftOf, newPredicate, subjectKind, type DraftNode, type DraftPredicate } from './condition-draft.ts';

export type HandoffAction = Extract<Extract<AutomationInput, { kind: 'PRICE_TRIGGER' }>['action'], { kind: 'ROUTE' }>;
/** What the form opens with. `root`: the condition, with what is missing left empty; null when the automation has none. `deviceZone`: its hours are the ones of whoever opens it, and UTC only holds their place. */
export type AutomationHandoff = { readonly deviceZone?: true } & ({ readonly input: AutomationInput; readonly complete: true } | { readonly complete: false; readonly name: string; readonly timezone: string; readonly checkEveryMinutes: number; readonly root: DraftNode; readonly action: HandoffAction | null });
const FRAGMENT = '#automation=', PAGE = '/app/automations';
/** Telegram and every browser take a link of this length; a longer automation is written in the form. */
export const HANDOFF_MAX = 1_900;
const encode = (value: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Any fixed instant: whether an expression is well formed does not depend on it, and the form checks the times again. */
const wellFormed = (root: DraftNode, every: number, timezone: string) => checkDraft(root, every, timezone, 0).ok;
const PRIVATE: ReadonlySet<string> = new Set(['HOLDING', 'POSITION']);
/** A comparison without what belongs to the owner's wallet. */
const withoutWallet = (node: DraftNode): DraftNode => node.op === 'IS' ? PRIVATE.has(subjectKind(node.metric)) ? { ...node, subject: null } : node : node.op === 'DURING' ? node
  : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: withoutWallet(node.node) } : { ...node, nodes: node.nodes.map(withoutWallet) };
const leaves = (node: DraftNode): readonly DraftPredicate[] => node.op === 'IS' ? [node] : node.op === 'DURING' ? [] : node.op === 'NOT' || node.op === 'SUSTAINED' ? leaves(node.node) : node.nodes.flatMap(leaves);

/** Control, invisible and text-direction characters: what is shown would not be what is written. */
const plainText = (text: unknown): boolean => typeof text === 'string' && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);
type Named = Pick<MarketToken, 'network' | 'mint' | 'symbol'>;
/** The address an official list of the network gives this symbol, or null when none is loaded or none has it. */
function officialAddress({ network, symbol }: Named): string | null {
  if (!symbol) return null;
  if (network === 'solana') return Object.values(SOLANA_MAINNET_TOKENS).find(token => token.symbol.toUpperCase() === symbol.toUpperCase())?.mint ?? null;
  const listed = resolveAssetReference(networkIdentity(network)?.chain ?? '', symbol);
  return listed.kind === 'FOUND' ? listed.asset.address?.toLowerCase() ?? null : null;
}
const addressOf = (token: Named) => token.network === 'solana' ? token.mint : token.mint.toLowerCase();
/** A token that uses the symbol an official list gives to another address. */
const imitates = (token: Named): boolean => { const official = officialAddress(token); return official !== null && official !== addressOf(token); };
/** The token by its address, with its symbol only when an official list says it is the token's own: anyone can write a symbol in a link, and a person reads it first. */
const byAddress = <T extends MarketToken>(token: T): T => token.symbol === null || officialAddress(token) === addressOf(token) ? token : { ...token, symbol: null };
const honest = (token: MarketToken): boolean => (token.symbol === null || plainText(token.symbol)) && !imitates(token);
const tokensOf = (p: DraftPredicate): readonly MarketToken[] => [p.subject, p.right].flatMap(side => side && 'token' in side && side.token ? [side.token] : []);
/** The trade as the chat writes one: the usual slippage at most, no wallet address, and a token that is what its symbol says. */
const usual = (action: HandoffAction | null): boolean => !action || action.slippageBps <= DEFAULT_SLIPPAGE_BPS && (action.asset === 'TOKEN' ? honest(action.token) : action.recipient === undefined && action.bitcoinSource === undefined);
/** The trade, its token by address. */
const plainAction = <T extends HandoffAction | null>(action: T): T => action?.asset === 'TOKEN' ? { ...action, token: byAddress(action.token) } : action;
/** A market by its id alone, and a token by its address. The name beside either in a link is from whoever wrote it, so the form looks the market up again. */
const unlabelled = <T>(side: T): T => { if (side && typeof side === 'object' && 'token' in side && side.token) return { ...side, token: byAddress(side.token as MarketToken) }; if (!side || typeof side !== 'object' || !('kind' in side) || side.kind !== 'MARKET' || !('label' in side)) return side; const { label: _label, ...rest } = side; void _label; return rest as T; };
const unnamed = <T extends DraftNode>(node: T): T => (node.op === 'IS' ? { ...node, subject: unlabelled(node.subject), right: unlabelled(node.right) } : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: unnamed(node.node) } : node.op === 'AND' || node.op === 'OR' ? { ...node, nodes: node.nodes.map(unnamed) } : node) as T;

type Unfinished = { readonly name: string; readonly timezone: string; readonly checkEveryMinutes: number; readonly root: DraftNode; readonly action?: HandoffAction | null };
/**
 * The page that opens the form with this automation, or null when it does not fit in a link. A purchase or sale of Bitcoin leaves out where it goes: that is a wallet address. Hours on the person's own
 * clock (`OWN_CLOCK_ZONE`) are written as UTC with a mark, and the form reads them on the device that opens it.
 */
export function automationHandoffPath(value: { readonly input: AutomationInput } | Unfinished): string | null {
  if ('input' in value) return onOwnClock(value.input) ? pathOf({ input: inTimeZone(value.input, 'UTC') }, true) : pathOf(value);
  return value.timezone === OWN_CLOCK_ZONE ? pathOf({ ...value, timezone: 'UTC' }, true) : pathOf(value);
}
function pathOf(value: { readonly input: AutomationInput } | Unfinished, deviceZone = false): string | null {
  let payload: unknown;
  const zone = deviceZone ? { zone: 'DEVICE' } : {};
  // A wider slippage limit than the usual one is set in the form, by the person who sees it.
  const within = <T extends HandoffAction | null>(action: T): T => action && action.slippageBps > DEFAULT_SLIPPAGE_BPS ? { ...action, slippageBps: DEFAULT_SLIPPAGE_BPS } : action;
  if ('input' in value) {
    const { input } = value, moved = movedBy(input), action = moved?.kind === 'ROUTE' ? moved : null;
    if ('action' in input && input.action && !moved) return null;
    const own = action && action.asset !== 'TOKEN' && (action.recipient !== undefined || action.bitcoinSource !== undefined);
    // Bitcoin on a schedule needs its address before it is anything the form can check: it is written there.
    if (own && input.kind !== 'PRICE_TRIGGER') return null;
    if (input.kind === 'PRICE_TRIGGER' && input.expression && (own || leaves(draftOf(input.expression.root)).some(p => PRIVATE.has(subjectKind(p.metric)))))
      return pathOf({ name: input.name, timezone: input.timezone, checkEveryMinutes: input.expression.checkEveryMinutes, root: draftOf(input.expression.root), action }, deviceZone);
    if (own) return null;
    payload = { v: 1, input: action ? { ...input, action: within(action) } : input, ...zone };
  } else {
    const { action } = value, kept = action && action.asset !== 'TOKEN' ? (({ recipient: _to, bitcoinSource: _from, ...rest }) => { void _to; void _from; return rest; })(action) : action ?? null;
    payload = { v: 1, name: value.name, timezone: value.timezone, every: value.checkEveryMinutes, root: withoutWallet(value.root), action: within(kept), ...zone };
  }
  const path = `${PAGE}${FRAGMENT}${encode(payload)}`;
  return path.length <= HANDOFF_MAX && readAutomationHandoff(path.slice(PAGE.length)) ? path : null;
}

/** The same for a finished condition. */
const bare = (node: ConditionNode): ConditionNode => node.op === 'IS' ? { ...node, subject: unlabelled(node.subject), ...'right' in node ? { right: unlabelled(node.right) } : {} } as ConditionNode : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: bare(node.node) }
  : node.op === 'AND' || node.op === 'OR' ? { ...node, nodes: node.nodes.map(bare) } : node;
const closed = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).sort().join() === [...keys].sort().join();
const NUMBER = /^(?:-?\d{1,30}(?:\.\d{1,18})?)?$/, ID = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
/** One part of an unfinished condition, read strictly: a comparison is either whole, by the editor's own check, or has nothing in the place that is missing. */
function nodeOf(value: unknown, every: number, timezone: string, budget: { left: number }): DraftNode | null {
  if (!value || typeof value !== 'object' || --budget.left < 0) return null;
  const node = value as Record<string, unknown>;
  if (typeof node.id !== 'string' || !ID.test(node.id)) return null;
  if (node.op === 'AND' || node.op === 'OR') {
    if (!closed(node, ['op', 'id', 'nodes']) || !Array.isArray(node.nodes) || node.nodes.length < 2) return null;
    const nodes = node.nodes.map(child => nodeOf(child, every, timezone, budget));
    return nodes.every((child): child is DraftNode => child !== null) ? { op: node.op as 'AND' | 'OR', id: node.id as string, nodes } : null;
  }
  if (node.op === 'NOT') { const inner = closed(node, ['op', 'id', 'node']) ? nodeOf(node.node, every, timezone, budget) : null; return inner && { op: 'NOT', id: node.id as string, node: inner }; }
  if (node.op === 'SUSTAINED') {
    const inner = closed(node, ['op', 'id', 'minutes', 'node']) && typeof node.minutes === 'string' && /^\d{1,5}$/.test(node.minutes) ? nodeOf(node.node, every, timezone, budget) : null;
    return inner && { op: 'SUSTAINED', id: node.id as string, minutes: node.minutes as string, node: inner };
  }
  if (node.op === 'DURING') {
    const probe = { ...newPredicate('flofi-probe'), value: '1' };
    return closed(node, ['op', 'id', 'weekdays', 'from', 'to']) && wellFormed({ op: 'AND', id: 'flofi-probe-and', nodes: [probe, node as unknown as DraftNode] }, every, timezone) ? node as unknown as DraftNode : null;
  }
  if (node.op !== 'IS' || !closed(node, ['op', 'id', 'metric', 'comparison', 'value', 'subject', 'right', 'reference', 'days']) || !METRICS.includes(node.metric as Metric) || !['LT', 'LTE', 'GT', 'GTE'].includes(node.comparison as string)
    || ![node.value, node.reference].every(text => typeof text === 'string' && NUMBER.test(text)) || typeof node.days !== 'string' || !/^\d{0,3}$/.test(node.days)) return null;
  const p = node as unknown as DraftPredicate;
  // Whose wallet it is has no place in a link: a holding or a position in one is refused, not opened.
  if (PRIVATE.has(subjectKind(p.metric))) return p.subject === null && p.right === null ? p : null;
  // What is there has to be right on its own: a missing number is read as any number would be, and nothing else is let through.
  if (wellFormed({ ...p, value: p.value || '1', reference: p.metric === 'PRICE_CHANGE' ? p.reference || '1' : p.reference, days: daysOf(p.metric) ? p.days || String(daysOf(p.metric)!.min) : p.days }, every, timezone)) return p;
  return p.subject === null && p.right === null ? p : null;
}
/** The automation of a link, or null for anything that is not exactly one FloFi writes. */
export function readAutomationHandoff(fragment: string): AutomationHandoff | null {
  if (!fragment.startsWith(FRAGMENT) || fragment.length > HANDOFF_MAX) return null;
  const body = fragment.slice(FRAGMENT.length);
  if (!/^[A-Za-z0-9_-]{1,1900}$/.test(body)) return null;
  try {
    const written: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))));
    // One spelling: a link with anything besides what this writes is not opened.
    if (encode(written) !== body || !written || typeof written !== 'object') return null;
    const { zone, ...value } = written as Record<string, unknown>;
    if (zone === undefined) return handoffOf(value);
    const read = zone === 'DEVICE' ? handoffOf(value) : null;
    return read && (read.complete ? timeZoneOf(read.input) : read.timezone) === 'UTC' ? { ...read, deviceZone: true } : null;
  } catch { return null; }
}
function handoffOf(value: unknown): AutomationHandoff | null {
  try {
    if (closed(value, ['v', 'input'])) {
      const given = value.input as AutomationInput;
      if (value.v !== 1 || !validateAutomationInput(given, Date.now()).ok) return null;
      // A deposit names a reserve of the registry and nothing else (`validateAutomationInput`), so it has no symbol or limit of its own to check here.
      const moved = movedBy(given), action = moved?.kind === 'ROUTE' ? moved : null, input = action ? { ...given, action: plainAction(action) } as AutomationInput : given;
      if ('action' in given && given.action && !moved || !usual(action) || !plainText(input.name) || input.expiresAt !== null) return null;
      if ('limits' in input && !(input.limits.maxAmountPerExecution === (moved?.amount ?? null) && input.limits.maxAmountPerPeriod === null && input.limits.maxOccurrencesPerPeriod === null && input.limits.cooldownMinutes === 0 && input.limits.maxSlippageBps === null)) return null;
      if (input.kind === 'DAILY_WATCH') return !('tokens' in input.watch) ? { input, complete: true } : input.watch.tokens.every(honest) ? { input: { ...input, watch: { ...input.watch, tokens: input.watch.tokens.map(byAddress) } } as AutomationInput, complete: true } : null;
      if (input.kind !== 'PRICE_TRIGGER') return { input, complete: true };
      if (!input.expression) return input.condition.asset !== 'TOKEN' ? { input, complete: true } : honest(input.condition.token) ? { input: { ...input, condition: { ...input.condition, token: byAddress(input.condition.token) } }, complete: true } : null;
      const parts = leaves(draftOf(input.expression.root));
      if (parts.some(p => PRIVATE.has(subjectKind(p.metric)) || !tokensOf(p).every(honest))) return null;
      return { input: { ...input, expression: { ...input.expression, root: bare(input.expression.root) } }, complete: true };
    }
    if (!closed(value, ['v', 'name', 'timezone', 'every', 'root', 'action']) || value.v !== 1 || !Number.isInteger(value.every) || (value.every as number) < 5 || (value.every as number) > 1_440 || typeof value.timezone !== 'string' || !validTimeZone(value.timezone)) return null;
    const every = value.every as number, root = nodeOf(value.root, every, value.timezone, { left: 16 });
    if (!root || !plainText(value.name) || !leaves(root).every(p => tokensOf(p).every(honest)) || !usual(value.action as HandoffAction | null)) return null;
    const limits = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, probe = { ...newPredicate('c1'), value: '1' };
    // The name and the trade are checked as they would be saved, beside a condition that is always well formed.
    const checked = checkDraft(probe, every, value.timezone, 0), action = value.action as HandoffAction | null;
    if (!checked.ok || action && (action.kind !== 'ROUTE' || action.asset !== 'TOKEN' && ('recipient' in action || 'bitcoinSource' in action))
      || !validateAutomationInput({ version: 1, kind: 'PRICE_TRIGGER', name: value.name, timezone: value.timezone, expression: checked.expression, action, limits, expiresAt: null }, Date.now()).ok) return null;
    return { complete: false, name: value.name as string, timezone: value.timezone, checkEveryMinutes: every, root: unnamed(root), action: plainAction(action) };
  } catch { return null; }
}
/** Whether a page FloFi links to is one of these, spelled exactly as FloFi spells it. */
export const isAutomationHandoff = (path: string): boolean => path.startsWith(`${PAGE}${FRAGMENT}`) && path.length <= HANDOFF_MAX && readAutomationHandoff(path.slice(PAGE.length)) !== null;
