// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): what the web chat looks up when FloFi has to know what a condition names (`CopilotReply.conditionRead`): the yield markets of a network, from
 * the route the condition editor uses, and the owner's own portfolio snapshot in this browser. Read-only. Both stay here: neither is part of a request to an AI model.
 */
import type { ConditionMarkets } from '../app/automation-reads';
import type { ConditionFacts, MarketsRead } from '../domain/condition-authoring';
import type { ConditionRead, PortfolioReadResult } from '../domain/copilot-conversation';

/** A market by name can need two lists (FloFi's own, then the provider's longer one); a condition about two networks asks for both at once. */
export const CONDITION_READS_PER_TURN = 3;
export type ConditionReadFacts = Pick<ConditionFacts, 'markets' | 'portfolio'>;
export function conditionReader(deps: { readonly markets: (network: string, search: string, signal: AbortSignal) => Promise<ConditionMarkets>; readonly portfolio: () => Promise<PortfolioReadResult> }) {
  return async (read: ConditionRead, previous: ConditionReadFacts = {}): Promise<ConditionReadFacts> => {
    const signal = new AbortController().signal;
    const lists = Promise.all(read.markets.map(async ({ network, search }): Promise<MarketsRead> => {
      // A list that did not answer says nothing about any market: it is never an empty one.
      try { const { markets, more, complete } = await deps.markets(network, search, signal); return { network, search, markets, more, complete }; } catch { return { network, search, markets: [], more: false, complete: false }; }
    }));
    const own = read.portfolio ? deps.portfolio().then((result): ConditionFacts['portfolio'] => result.ok ? { ok: true, snapshot: result.report.snapshot } : { ok: false }, (): ConditionFacts['portfolio'] => ({ ok: false })) : previous.portfolio;
    const [markets, portfolio] = await Promise.all([lists, own]);
    return { markets: [...(previous.markets ?? []).filter(old => !markets.some(item => item.network === old.network && item.search === old.search)), ...markets], ...portfolio ? { portfolio } : {} };
  };
}
