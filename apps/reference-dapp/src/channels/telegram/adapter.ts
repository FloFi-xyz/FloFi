// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: Telegram as a Channel Core adapter and provider — provider concerns only. Requester identity on /approve: client
 * `telegram:<bot id>`, shown as "Telegram".
 *
 * What the Bot API offers, and nothing more: no messaging window (a bot may write to a user who started it, until the user blocks it),
 * no delivery or read receipts (a message is SENT when the API accepted it), no idempotency key (an UNCERTAIN send is never confirmed,
 * so it is never resent), throughput limits answered with 429 and `retry_after`, and callback queries that must be answered.
 *
 * BUILD-WORKFLOW-VISUAL-PRESENTATION-001: a reply with a rendered workflow picture is sent as one photo message (picture, the whole text as
 * caption, the same buttons). If Telegram rejects the photo itself (a 400 other than an unknown chat, or a too-large request), the same
 * attempt sends the text message instead; throttling, unavailability and uncertain outcomes keep their classes, so retries, deduplication
 * and "never resend an uncertain send" are unchanged.
 */
import type { ChannelAdapter, ChannelProvider, SendResult } from '../core/types.ts';
import { telegramSecrets, type TelegramConfig } from './config.ts';
import { captionFits, choicesFitKeyboard, renderSendMessage, renderSendPhoto } from './render.ts';
import { classifySend, telegramApi, type TelegramApi } from './transport.ts';
import { MAX_UPDATE_BYTES, parseUpdate, secretTokenValid, TELEGRAM_CHANNEL } from './webhook.ts';

/** Telegram refused the photo itself (not the chat, the token or the rate): the text message can still go out in the same attempt. */
const photoRejected = (result: SendResult) => !result.ok && result.failure === 'PERMANENT' && result.code === 'PROVIDER_REJECTED';
export function createTelegramAdapter(botId: string, api: TelegramApi): ChannelAdapter {
  const adapter: ChannelAdapter = { channel: TELEGRAM_CHANNEL, clientId: `telegram:${botId}`, displayName: 'Telegram', windowHours: null,
    outsideWindow: ['REPLY', 'APPROVAL', 'NOTIFICATION'], deliveryReports: [], confirmsUncertainSends: false, choicesFit: choicesFitKeyboard, linkWithChoices: true,
    send: async (to, reply, _correlationId, context) => {
      // P07 (BUILD-FLOFI-PRODUCT-FIX-002): with the picture, the short caption (the picture states the steps); without it, the complete text.
      const pictured = reply.caption ? { ...reply, text: reply.caption, format: reply.format?.captionTitle ? { title: reply.format.captionTitle } : {} } : reply;
      if (context?.image && captionFits(pictured)) {
        const photo = classifySend(await api('sendPhoto', renderSendPhoto(to, pictured, context.image), 20_000), to.value);
        if (!photoRejected(photo)) return photo;
      }
      return classifySend(await api('sendMessage', renderSendMessage(to, reply)), to.value);
    },
    // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the native typing indicator while FloFi's model answers; best effort, short timeout, nothing sent.
    working: async to => { await api('sendChatAction', { chat_id: to.value, action: 'typing' }, 3_000); } };
  return Object.freeze(adapter);
}

export function createTelegramProvider(config: TelegramConfig, fetchImpl: typeof fetch = fetch): ChannelProvider {
  const api = telegramApi({ token: config.token, apiBase: config.apiBase }, fetchImpl);
  return Object.freeze({ route: 'telegram', mode: config.loopback ? 'fixture' : 'live', businessId: config.botId, maxBodyBytes: MAX_UPDATE_BYTES,
    authenticationFailure: 'TELEGRAM_SECRET_TOKEN_INVALID', adapter: createTelegramAdapter(config.botId, api), handshake: null,
    authentic: (_raw: Uint8Array, headers: Headers) => secretTokenValid(headers.get('x-telegram-bot-api-secret-token'), config.webhookSecret),
    normalize: (body: unknown, receivedAt: Date) => parseUpdate(body, config, receivedAt),
    // Stops the button's loading indicator; best effort, and nothing depends on it.
    acknowledge: async (ids: readonly string[]) => { for (const id of ids) await api('answerCallbackQuery', { callback_query_id: id }, 3_000).catch(() => undefined); },
    secrets: telegramSecrets(config) });
}
