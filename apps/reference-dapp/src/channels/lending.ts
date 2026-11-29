// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the read-only Kamino Lend / Jupiter Lend reads of a Telegram conversation (HTTP/dispatch wiring only —
 * not Channel Core), so "Compare Kamino and Jupiter Lend for depositing USDC" and "Show my lending positions on Solana" are answered in Telegram
 * exactly as in FloFi's web chat:
 *
 *   reads     the ONE shared server read path (`server/solana-lending-reads.ts`: each protocol's own flow and mode, cached and time-bounded), merged
 *             into the conversation's facts by the web chat's own reader (`state/copilot-lending-reads.ts`)
 *   owner     positions only for the Solana wallet the owner linked to this conversation (the existing Telegram ↔ wallet automation link, the same
 *             binding proof the Flight gate uses); no link, an expired link or an EVM link reads no positions
 *   tools     the Copilot tool `compare_lending_markets` gets the same comparison port (`channelLendingMarkets`)
 *
 * Read-only: nothing here simulates, signs, sends or authorizes; a link is binding proof only, never financial authority. WhatsApp keeps no
 * wallet link and is not offered lending reads (BUILD §11: no WhatsApp expansion).
 */
import { ownerOfConversation } from '../automations/subscriptions.ts';
import type { CopilotToolPorts } from '../platform/copilot-tools.ts';
import { solanaLendingComparisonRead, solanaLendingPositionsRead } from '../server/solana-lending-reads.ts';
import { lendingReader } from '../state/copilot-lending-reads.ts';
import type { ChannelLendingPort } from './core/service.ts';
import type { ChannelId } from './core/types.ts';
import type { ChannelHost } from './runtime.ts';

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

/** The conversation's lending reads, or null where they are not offered (any channel but Telegram). */
export function channelLendingReads(env: Env, host: ChannelHost, channel: ChannelId): ChannelLendingPort | null {
  if (channel !== 'TELEGRAM') return null;
  const read = lendingReader({
    positions: owner => settled(() => solanaLendingPositionsRead(env, owner), 'SOLANA_LENDING_READ_FAILED'),
    compare: query => settled(() => solanaLendingComparisonRead(env, query), 'SOLANA_LENDING_READ_FAILED'),
  });
  return {
    owner: async (conversationId, now) => {
      const owner = await ownerOfConversation(host.db, host.tenantId, conversationId, now);
      return owner?.namespace === 'solana' ? owner.address : null;
    },
    read,
  };
}
