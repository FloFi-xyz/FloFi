// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the read-only Kamino Lend / Jupiter Lend market comparison of a Telegram conversation (HTTP/dispatch wiring
 * only — not Channel Core), so "Compare Kamino and Jupiter Lend for depositing USDC" is answered in Telegram exactly as in FloFi's web chat:
 *
 *   reads     the ONE shared server read path (`server/solana-lending-reads.ts`: each protocol's own flow and mode, cached and time-bounded), merged
 *             into the conversation's facts by the web chat's own reader (`state/copilot-lending-reads.ts`)
 *   owner     none: a chat conversation knows no owner wallet (the automation-notification link was consented for notifications only and is never
 *             used as an owner binding), so no position is ever read here; FloFi says positions are on the FloFi Dashboard and in its web chat
 *   tools     the Copilot tool `compare_lending_markets` gets the same comparison port (`channelLendingMarkets`)
 *
 * Read-only public market data: nothing here simulates, signs, sends, authorizes or reads an owner. WhatsApp is not offered lending reads (BUILD §11:
 * no WhatsApp expansion).
 */
import type { CopilotToolPorts } from '../platform/copilot-tools.ts';
import { solanaLendingComparisonRead } from '../server/solana-lending-reads.ts';
import { lendingReader } from '../state/copilot-lending-reads.ts';
import type { ChannelLendingPort } from './core/service.ts';
import type { ChannelId } from './core/types.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Result = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const settled = async (work: () => Promise<unknown>, fallback: string): Promise<Result> => {
  try { return { ok: true, value: await work() }; } catch (cause) { return { ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback }; }
};

/** The comparison port of the channel's Copilot tools (`compare_lending_markets`), over the shared read. */
export function channelLendingMarkets(env: Env): NonNullable<CopilotToolPorts['lendingMarkets']> {
  return query => settled(() => solanaLendingComparisonRead(env, query), 'LENDING_MARKETS_FAILED');
}

/** The conversation's lending comparison read, or null where it is not offered (any channel but Telegram). Positions are never read here. */
export function channelLendingReads(env: Env, channel: ChannelId): ChannelLendingPort | null {
  if (channel !== 'TELEGRAM') return null;
  const read = lendingReader({
    // A chat has no owner wallet: the reader answers a positions request with SOLANA_LENDING_OWNER_REQUIRED without calling this.
    positions: async () => ({ ok: false, code: 'SOLANA_LENDING_OWNER_REQUIRED' }),
    compare: query => settled(() => solanaLendingComparisonRead(env, query), 'SOLANA_LENDING_READ_FAILED'),
  });
  return { read: (request, previous) => read(request, null, previous) };
}
