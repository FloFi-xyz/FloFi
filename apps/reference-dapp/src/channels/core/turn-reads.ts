// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: the reads of one turn of a chat, inside the time the turn has (`turn-time.ts`). No read is added here, and none changes what it may read. */
import { yieldReadKey } from '../../domain/yield-chat';
import type { ChannelLendingReads, ChannelMarketRead, ChannelYieldRead } from './conversation.ts';
import type { TelegramPortfolio } from './portfolio.ts';
import { isLate, within } from './turn-time.ts';

/** What one turn may read, or null where the chat, its deployment or its grant does not offer it. */
export type TurnReads = { readonly portfolio: TelegramPortfolio | null; readonly lending: ChannelLendingReads | null; readonly market: ChannelMarketRead | null; readonly yields: ChannelYieldRead | null;
  readonly catalogs: ((text: string, intent?: unknown) => Promise<void>) | null };
/**
 * The reads of one turn, each within what is left of it (`leftMs`). A late one is what it is when its provider does not answer, so the rest of the message is still answered. The snapshot of the person's wallets
 * is read once for the turn, whatever number of its answers need it, so their figures agree.
 */
export function timelyReads({ portfolio, lending, market, yields, catalogs }: TurnReads, leftMs: () => number): TurnReads {
  const snapshot = portfolio?.port.snapshot, guardians = portfolio?.guardians, snapshots = new Map<string, ReturnType<NonNullable<typeof snapshot>>>(), failed = { ok: false as const, code: 'AUTOMATION_UNAVAILABLE' };
  /** `read`, or what stands for it when it is late. Any other failure is what it was. */
  const timely = <T>(read: () => Promise<T>, late: () => T): Promise<T> => within(read, leftMs()).catch((cause: unknown) => { if (!isLate(cause)) throw cause; return late(); });
  return {
    portfolio: portfolio && { ...portfolio, port: { ...portfolio.port, balances: wallet => within(() => portfolio.port.balances(wallet), leftMs()),
      ...snapshot ? { snapshot: wallets => { const key = JSON.stringify(wallets), read = snapshots.get(key) ?? within(() => snapshot(wallets), leftMs()); snapshots.set(key, read); return read; } } : {} },
    ...guardians ? { guardians: { view: () => timely(guardians.view, () => failed), histories: rules => timely(() => guardians.histories(rules), () => rules.map(() => failed)) } } : {} },
    lending: lending && { read: (request, previous) => timely(() => lending.read(request, previous), () => previous ?? { owner: null }) },
    market: market && ((request, previous) => within(() => market(request, previous), leftMs())),
    yields: yields && ((read, previous = []) => timely(() => yields(read, previous), () => { const key = yieldReadKey(read); return [...previous.filter(item => item.key !== key), { key, code: 'YIELD_READ_TIMEOUT' }]; })),
    // Without its official catalog a network still has the assets FloFi pins.
    catalogs: catalogs && ((text, intent) => timely(() => catalogs(text, intent), () => undefined)),
  };
}
