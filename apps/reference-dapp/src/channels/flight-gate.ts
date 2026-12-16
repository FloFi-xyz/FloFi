// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Closed-beta gate wiring for conversational channels (HTTP/dispatch only — not Channel Core). Reuses the existing Telegram↔wallet
 * automation notification link as binding proof, then re-checks the linked wallet's Flight grant server-side. The link alone never
 * grants beta access or financial authority.
 *
 * WhatsApp keeps provider controls and has no automation wallet link in this release: private authoring stays closed under beta/closed
 * while HELP/STOP/privacy and delivery/status/reconciliation remain available through Channel Core.
 */
import { ownersOfConversation } from '../automations/subscriptions.ts';
import { betaAccessMode, createBetaAccessStore } from '../flight/beta-access.ts';
import { flightCalendarFrom } from '../flight/campaign.ts';
import type { ChannelPrivateAuthorizer } from './core/service.ts';
import type { ChannelId } from './core/types.ts';
import type { ChannelHost } from './runtime.ts';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * `null` while the rollout is open (no channel Flight gate). Otherwise every private turn re-resolves the conversation's live
 * Telegram automation link and the linked wallet's Flight grant at drain time.
 */
export function channelPrivateAuthorizer(env: Env, host: ChannelHost, channel: ChannelId): ChannelPrivateAuthorizer | null {
  const mode = betaAccessMode(env);
  if (mode === 'open') return null;
  return async (conversationId, now) => {
    if (mode !== 'beta') return { ok: false, code: 'BETA_ACCESS_CLOSED' };
    if (channel !== 'TELEGRAM') return { ok: false, code: 'BETA_CHANNEL_ACCESS_CLOSED' };
    const { calendar } = flightCalendarFrom(env);
    if (!calendar) return { ok: false, code: 'BETA_CONFIGURATION_INVALID' };
    // P06: a chat linked to a FloFi account stands for every wallet the account verifiably holds; one wallet with Flight access admits it.
    const owners = await ownersOfConversation(host.db, host.tenantId, conversationId, now);
    if (!owners.length) return { ok: false, code: 'BETA_CHANNEL_NOT_LINKED' };
    const access = createBetaAccessStore(host, calendar, env);
    let refused = 'BETA_CHANNEL_NOT_LINKED';
    for (const owner of owners) {
      const result = await access.requireWallet(owner, now.getTime());
      if (result.ok) return { ok: true };
      refused = result.code;
    }
    return { ok: false, code: refused };
  };
}
