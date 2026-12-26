// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P01): "200 USDC on Base, 60% into ETH and 40% into cbBTC". The model reads the message and does the sums; here FloFi checks them, so a figure nobody wrote is taken only when it is exactly the
 * part the person gave to that token. It reads no verb and no intention: one written total, percentages, the tokens written beside them, and exact decimal arithmetic. Anything else is asked about, as it was.
 *
 * Pure.
 */
import type { CopilotAction } from './copilot-intent';

type Swap = Extract<CopilotAction, { type: 'SWAP' }>;
const PERCENT = /(?<![\p{L}\d.,])(\d{1,3}(?:[.,]\d{1,4})?)\s*%/gu, FIGURE = /(?<![\p{L}\d.,])\d(?:[\d.,]*\d)?(?![.,]?\d)(?!\s*%)(?!\p{L})/gu;
/** A total is of the token that is spent only when that token is written right after it ("200 USDC"), with no sign of money before. "$200 of my ETH" is money and "10 mil USDC" is not ten: both are asked about like any other. */
function amountOfToken(text: string, token: string, from: number, to: number): boolean {
  return !/[$€£¥]\s*$/u.test(text.slice(0, from)) && new RegExp(`^\\s*${token.replace(/[^\p{L}\p{N}]/gu, '\\$&')}(?![\\p{L}\\d])`, 'iu').test(text.slice(to));
}
/** A decimal as whole units of 10^-24, exactly; null when it is not one. */
function exact(value: string): bigint | null {
  const found = /^(\d{1,30})(?:\.(\d{1,18}))?$/.exec(value);
  return found ? BigInt(found[1]! + (found[2] ?? '').padEnd(24, '0')) : null;
}
/** How far a token stands from a percentage, in characters, at its nearest; null when it is not written. */
function distance(text: string, token: string, from: number, to: number): number | null {
  const places = [...text.matchAll(new RegExp(`(?<![\\p{L}\\d])${token.replace(/[^\p{L}\p{N}]/gu, '\\$&')}(?![\\p{L}\\d])`, 'giu'))].map(match => match.index >= to ? match.index - to : from - match.index - match[0].length);
  return places.length ? Math.min(...places) : null;
}
/** Every way of giving each of `count` tokens one percentage of its own. */
const orders = (count: number, used: readonly number[] = []): readonly (readonly number[])[] => used.length === count ? [used] : Array.from({ length: count }, (_, at) => at).filter(at => !used.includes(at)).flatMap(at => orders(count, [...used, at]));
/**
 * What each step spends by the person's own percentages, or null when the message is not such a split: swaps of one token on one network, one total, one percentage for each step beside the token it is for, and no more than the
 * whole. The model says which part each token has: this only has to agree with it, or the person is asked.
 */
export function percentSplit(actions: readonly CopilotAction[], message: string): readonly string[] | null {
  if (actions.length < 2 || actions.length > 5 || !actions.every((action): action is Swap => action.type === 'SWAP')) return null;
  const [first] = actions, tokens = actions.map(action => action.outputAsset);
  if (!first!.inputAsset || actions.some(action => action.inputAsset?.toUpperCase() !== first!.inputAsset!.toUpperCase() || action.network !== first!.network) || tokens.some(token => !token) || new Set(tokens.map(token => token!.toUpperCase())).size < tokens.length) return null;
  const shares = [...message.matchAll(PERCENT)], bare = message.replace(/0x[0-9a-fA-F]+/g, ' '), figures = [...bare.matchAll(FIGURE)], totals = figures.map(match => match[0]);
  if (shares.length !== actions.length || totals.length !== 1 || !amountOfToken(bare, first!.inputAsset, figures[0]!.index, figures[0]!.index + totals[0]!.length)) return null;
  // "1,000" and "1.000" are read two ways: such a total is asked about like any other.
  const [total] = totals.map(value => /^\d+(?:[.,]\d{1,2})?$/.test(value) || /^\d+[.,]\d{4,}$/.test(value) ? exact(value.replace(',', '.')) : null), parts = shares.map(match => exact(match[1]!.replace(',', '.')));
  if (!total || parts.some(part => !part) || parts.reduce<bigint>((sum, part) => sum + part!, 0n) > exact('100')!) return null;
  // Each percentage belongs to the token it stands beside, taken together: "60% em ETH e 40% em cbBTC", "ETH 60%, cbBTC 40%", "60% ETH e o cbBTC leva os outros 40%". Two readings as near as each other are none.
  const gaps = tokens.map(token => shares.map(match => distance(message, token!, match.index, match.index + match[0].length)));
  if (gaps.some(row => row.includes(null))) return null;
  const ways = orders(tokens.length).map(order => ({ order, far: order.reduce((sum, share, token) => sum + gaps[token]![share]!, 0) })).sort((one, other) => one.far - other.far);
  if (ways[0]!.far === ways[1]!.far) return null;
  const hundred = exact('100')!, unit = exact('1')!, amounts = ways[0]!.order.map(place => { const product = total * parts[place]!; return product % hundred ? null : product / hundred; });
  if (amounts.some(amount => amount === null || amount <= 0n)) return null;
  return amounts.map(amount => { const whole = amount! / unit, rest = (amount! % unit).toString().padStart(24, '0').replace(/0+$/, ''); return rest ? `${whole}.${rest}` : String(whole); });
}
