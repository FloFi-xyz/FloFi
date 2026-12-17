// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P04-A): "Me avisa no Telegram quando o SOL cair 1%" — the agent answered that FloFi has no Telegram integration.
 * Nothing in its instructions or tools said otherwise: Telegram (@FloFiAppBot) was described only in the channel capability registry and the
 * Automations page. The agent now reads the signed-in person's real link state with this tool, and its instructions name the integration from
 * that registry (`telegramCapabilityNote`).
 *
 * Read only and owner-scoped: the state comes from the Automations `overview` operation for a wallet THIS browser proved (the verified session
 * principal, never an argument the model chose) and the verified FloFi account session, exactly what the Automations page shows. It never links,
 * unlinks, sends or schedules anything; an automation is still proposed and confirmed by the person (`propose_automation`).
 */
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import type { WorkflowOwner } from '../domain/saved-workflow.ts';
import { SURFACE_CAPABILITIES } from '../platform/channel-capabilities.ts';

export const COPILOT_NOTIFICATION_TOOL_NAME = 'get_notification_status';
export const COPILOT_NOTIFICATION_TOOL_DEFINITION = Object.freeze({ type: 'function', name: COPILOT_NOTIFICATION_TOOL_NAME, strict: false,
  description: 'Whether the signed-in person\'s FloFi account or wallet has a Telegram chat linked for automation notifications (scheduled purchases that are due, ' +
    'price conditions that were met, requests waiting for their signature), and how to link one. Call it before saying anything about notifying them on Telegram. Read only.',
  parameters: { type: 'object', additionalProperties: false, required: [], properties: {} } });

/** What the Automations `overview` returns about Telegram (`automations/service.ts`). */
type TelegramView = { readonly available: boolean; readonly linked: { readonly expiresAt: string; readonly scope: 'WALLET' | 'ACCOUNT' } | null;
  readonly account: { readonly linked: boolean; readonly holdsWallet: boolean } | null };
type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
export type CopilotNotificationDeps = {
  /** The wallets this browser proved (verified session principals). */
  readonly principals: () => Promise<readonly WorkflowOwner[]>;
  /** The Automations overview for one verified owner (server-side, owner-scoped). */
  readonly overview: (owner: WorkflowOwner) => Promise<Result<{ readonly telegram?: TelegramView }>>;
};
const HOW_TO_CONNECT = 'Open Automations in FloFi, then Notification settings, and choose Link Telegram: FloFi shows a one-time code; send "automations <code>" to ' +
  '@FloFiAppBot on Telegram. Signed in with a FloFi account, one link covers every wallet the account holds. Sending STOP in the chat ends it.';

/** The Telegram line of the agent's instructions, from the channel capability registry (repository truth), never a hardcoded answer. */
export function telegramCapabilityNote(): string {
  const telegram = SURFACE_CAPABILITIES.find(surface => surface.id === 'telegram')!;
  return `Telegram is integrated with FloFi. ${telegram.activation} A FloFi account (or a wallet) links one Telegram chat for its automations' notifications: ` +
    'a scheduled purchase that is due, a price condition that was met, a request that waits for the person\'s signature; they arrive while FloFi is closed. ' +
    'When someone asks to be told something on Telegram, check get_notification_status when it is among your tools: linked, prepare the automation they described ' +
    'with propose_automation (its notifications reach that chat; nothing is scheduled until they confirm); not linked, say how to link it and offer to prepare ' +
    'the automation meanwhile; if the status cannot be read right now, say exactly that. Without that tool you cannot see their link state: never claim it, ' +
    'and say they can check or link Telegram on the Automations page (Notification settings). Delivery depends on Telegram running on this FloFi deployment. ' +
    'Never say FloFi has no Telegram integration.';
}

export function copilotNotificationTool(deps: CopilotNotificationDeps): CopilotExtraTools {
  const result = (output: Record<string, unknown>): CopilotToolResult =>
    ({ name: COPILOT_NOTIFICATION_TOOL_NAME, category: 'ACCOUNT', outcome: output.ok === false ? String(output.code) : 'OK', output });
  return {
    definitions: [COPILOT_NOTIFICATION_TOOL_DEFINITION],
    run: async (name): Promise<CopilotToolResult> => {
      if (name !== COPILOT_NOTIFICATION_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      let owners: readonly WorkflowOwner[];
      try { owners = await deps.principals(); } catch { return result({ ok: false, code: 'NOTIFICATION_STATUS_UNAVAILABLE', reason: 'SESSION_UNREADABLE', readOnly: true }); }
      if (!owners.length) return result({ ok: true, readOnly: true, telegram: 'SIGN_IN_REQUIRED',
        note: 'The person has no signed-in wallet in this browser, so their link cannot be read. Telegram notifications exist: ask them to connect and sign in with their wallet, then link Telegram. ' + HOW_TO_CONNECT });
      const failures: string[] = [];
      let notLinked: TelegramView | null = null;
      for (const owner of owners) {
        let read: Result<{ readonly telegram?: TelegramView }>;
        try { read = await deps.overview(owner); } catch { read = { ok: false, code: 'AUTOMATION_UNAVAILABLE' }; }
        if (!read.ok) { failures.push(read.code); continue; }
        const telegram = read.value.telegram;
        if (!telegram) { failures.push('AUTOMATION_RESPONSE_INVALID'); continue; }
        if (!telegram.available) return result({ ok: true, readOnly: true, telegram: 'NOT_AVAILABLE_ON_THIS_DEPLOYMENT',
          note: 'Telegram notifications are not running on this FloFi deployment right now; automations still show their notifications on the Automations page.' });
        if (telegram.linked || telegram.account?.linked) return result({ ok: true, readOnly: true, telegram: 'CONNECTED', scope: telegram.linked?.scope ?? 'ACCOUNT',
          ...telegram.linked ? { linkedUntil: telegram.linked.expiresAt } : {},
          note: 'Automation notifications for this person reach their linked Telegram chat. Prepare the automation they asked for with propose_automation; nothing is scheduled until they confirm.' });
        notLinked = telegram;
      }
      if (notLinked) return result({ ok: true, readOnly: true, telegram: 'NOT_CONNECTED', howToConnect: HOW_TO_CONNECT,
        note: 'Telegram is available but not linked for this person yet. Explain how to link it; you may still prepare the automation (it notifies in FloFi until a chat is linked).' });
      // Every read failed: a temporary failure to read the state, never "no integration".
      return result({ ok: false, code: 'NOTIFICATION_STATUS_UNAVAILABLE', readOnly: true, reasons: [...new Set(failures)].slice(0, 4),
        note: 'FloFi could not read the Telegram link state right now. Say that this check failed temporarily; Telegram notifications still exist.' });
    },
  };
}
