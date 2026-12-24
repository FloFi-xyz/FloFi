// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P04-A): "Me avisa no Telegram quando o SOL cair 1%" was answered with "FloFi has no Telegram integration".
 * The agent now names the integration from the channel capability registry and reads the person's real link state (owner-scoped, read only).
 */
import { describe, expect, it } from 'vitest';
import { copilotNotificationTool, COPILOT_NOTIFICATION_TOOL_NAME, telegramCapabilityNote, type CopilotNotificationDeps } from './copilot-notification-tool';
import { copilotAgentInstructions } from './copilot-agent';
import { SURFACE_CAPABILITIES } from '../platform/channel-capabilities';
import { declaredAnswers } from './copilot-tool-answers.test-harness';

const OWNER = { namespace: 'solana' as const, address: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' };
const view = (telegram: Record<string, unknown>) => ({ ok: true as const, value: { telegram: { available: true, linked: null, account: null, ...telegram } as never } });
const { declared, both } = declaredAnswers(), run = async (deps: Partial<CopilotNotificationDeps>) => declared(await copilotNotificationTool({ principals: async () => [OWNER], overview: async () => view({}), ...deps })
  .run(COPILOT_NOTIFICATION_TOOL_NAME, '{}', { language: 'PT' })).output;

describe('P04-A: the agent knows FloFi\'s Telegram integration and the person\'s real link state', () => {
  it('its instructions name the integration from the capability registry on every surface, and never deny it', () => {
    const telegram = SURFACE_CAPABILITIES.find(surface => surface.id === 'telegram')!;
    for (const surface of ['WEB', 'TELEGRAM', 'WHATSAPP'] as const) {
      const instructions = copilotAgentInstructions(surface);
      expect(instructions).toContain(telegram.activation);
      expect(instructions).toContain('Never say FloFi has no Telegram integration.');
      expect(instructions).toContain('get_notification_status');
    }
    expect(telegramCapabilityNote()).toMatch(/propose_automations.*nothing is scheduled until they confirm/);
    // Surfaces without the status tool (the Telegram and WhatsApp agents) never claim a link state.
    expect(telegramCapabilityNote()).toContain('Without that tool you cannot see their link state: never claim it');
  });
  it('linked (wallet or account): CONNECTED, so the automation can be prepared for confirmation', async () => {
    expect(await run({ overview: async () => view({ linked: { expiresAt: '2027-06-01T00:00:00.000Z', scope: 'ACCOUNT' } }) }))
      .toMatchObject({ ok: true, readOnly: true, telegram: 'CONNECTED', scope: 'ACCOUNT', linkedUntil: '2027-06-01T00:00:00.000Z' });
    expect(await run({ overview: async () => view({ account: { linked: true, holdsWallet: false } }) })).toMatchObject({ ok: true, telegram: 'CONNECTED' });
  });
  it('not linked: NOT_CONNECTED with the existing way to link it; no wallet session: sign in first (the integration still exists)', async () => {
    const not = await run({});
    expect(not).toMatchObject({ ok: true, telegram: 'NOT_CONNECTED' });
    expect(String(not.howToConnect)).toMatch(/Notifications.*automations <code>.*@FloFiAppBot/);
    expect(await run({ principals: async () => [] })).toMatchObject({ ok: true, telegram: 'SIGN_IN_REQUIRED' });
    expect(await run({ overview: async () => view({ available: false }) })).toMatchObject({ ok: true, telegram: 'NOT_AVAILABLE_ON_THIS_DEPLOYMENT' });
  });
  it('a status it cannot read is a temporary failure with its reason, never "no integration"', async () => {
    const failed = await run({ overview: async () => ({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }) });
    expect(failed).toMatchObject({ ok: false, code: 'NOTIFICATION_STATUS_UNAVAILABLE', reasons: ['AUTOMATION_UNAVAILABLE'] });
    expect(String(failed.note)).toMatch(/failed temporarily; Telegram notifications still exist/);
    expect(await run({ principals: async () => { throw new Error('cookie'); } })).toMatchObject({ ok: false, code: 'NOTIFICATION_STATUS_UNAVAILABLE' });
  });
  it('is read only: it links, unlinks, sends and schedules nothing (one overview read per verified wallet)', async () => {
    const calls: unknown[] = [];
    await run({ overview: async owner => { calls.push(owner); return view({}); } });
    expect(calls).toEqual([OWNER]);
    const tool = copilotNotificationTool({ principals: async () => [OWNER], overview: async () => view({}) });
    expect(tool.definitions.map(definition => definition.name)).toEqual(['get_notification_status']);
    expect((await tool.run('telegramLinkCode', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
  });
});
it('every answer above was the one the tool declares, served and refused', () => { both(['get_notification_status']); });
