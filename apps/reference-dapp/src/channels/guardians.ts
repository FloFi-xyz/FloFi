// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): the Guardians a Telegram chat may read (wiring only, not Channel Core). It is made for one live portfolio grant, with the wallets that grant holds at that
 * moment, and has no other: no message, chat identity or browser session names a wallet here, and a rule of another wallet answers as one that does not exist (`automationOperation`).
 *
 * Two reads, the ones the FloFi app makes (`server/guardian-operation.ts`): every Guardian of those wallets, and the recorded checks of a rule. Nothing here creates, edits, pauses, resumes, deletes or
 * prepares: a chat only links to FloFi for that (`domain/guardian-channel.ts`). Loaded on first use, so a message about anything else never loads the automation service.
 */
import type { PositionWallet } from '../domain/defi-positions.ts';
import type { GuardianChannelReads } from '../domain/guardian-channel.ts';

type Env = Readonly<Record<string, string | undefined>>;
export function channelGuardians(env: Env, wallets: readonly PositionWallet[]): GuardianChannelReads {
  const granted = wallets.map(({ namespace, address }) => ({ namespace, address })), operations = () => import('../server/guardian-operation.ts');
  // The account of a browser is never part of a chat's read, even when the same process serves both.
  const seams = { env, principals: async () => granted, account: async () => null }, failed = () => ({ ok: false as const, code: 'AUTOMATION_UNAVAILABLE' });
  return {
    view: async () => { try { return await (await operations()).guardiansOf(null, seams); } catch { return failed(); } },
    histories: rules => Promise.all(rules.map(async ({ owner, ruleId }) => { try { return await (await operations()).guardianHistory({ ...owner, ruleId }, seams); } catch { return failed(); } })),
  };
}
