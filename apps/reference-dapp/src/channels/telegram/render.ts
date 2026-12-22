// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: Channel Core replies as Telegram Bot API `sendMessage` parameters, within the documented limits:
 *
 *   a reply with the approval link   text + an inline keyboard with one URL button (Telegram opens it in the user's browser; the secret
 *                                    stays in the URL fragment, which no server receives)
 *   a reply with ≤ 6 short choices   text + an inline keyboard of callback buttons (callback_data = the choice id, ≤ 64 bytes)
 *   anything else                    text (≤ 4096 characters)
 *
 * Plain text (no parse_mode) and link previews off. A reply with a `format` is sent as Telegram HTML: only the tags written here (a bold title,
 * monospaced lines) and every character of the text itself escaped, so no word of a message is ever markup.
 *
 * BUILD-WORKFLOW-VISUAL-PRESENTATION-001: a reply whose workflow picture was rendered, and whose text fits a caption, becomes `sendPhoto`
 * — the PNG uploaded as bytes (multipart, never a URL), the same text as its caption and the same inline keyboard.
 */
import type { MultipartFile } from '../core/provider-http.ts';
import type { ChannelAddress, ChannelImage, ChannelReply, ReplyChoice } from '../core/types.ts';

export const TELEGRAM_LIMITS = Object.freeze({ text: 4_096, caption: 1_024, buttons: 6, buttonText: 64, callbackData: 64 });
const clip = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1)}…`;
/** Whether choices can be callback buttons; otherwise Channel Core lists them as numbers in the text. */
export const choicesFitKeyboard = (choices: readonly ReplyChoice[]) => choices.length > 0 && choices.length <= TELEGRAM_LIMITS.buttons
  && choices.every(c => c.label.length >= 1 && c.label.length <= TELEGRAM_LIMITS.buttonText && /^[A-Za-z0-9_.:-]{1,64}$/.test(c.id));

/** Buttons per row: three short ones together, short ones two by two, and one per row when a label needs the width. */
const perRow = (labels: readonly string[]) => labels.length === 3 && labels.every(label => label.length <= 14) ? 3 : labels.every(label => label.length <= 20) ? 2 : 1;
/**
 * The inline keyboard of a reply: its one URL button first (BUILD-FLOFI-UNIVERSAL-CHANNELS-001: followed by its fitting choices, the one-tap actions
 * under an approval message), or its fitting choices as callback buttons; null when it has neither.
 */
function keyboard(reply: ChannelReply): Record<string, unknown> | null {
  const choices = choicesFitKeyboard(reply.choices) ? reply.choices.map(c => ({ text: c.label, callback_data: c.id })) : [];
  // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: an approval's native signing buttons, one row under its link (at most two wallets).
  const wallets = (reply.walletLinks ?? []).slice(0, 2).map(l => ({ text: clip(l.label, TELEGRAM_LIMITS.buttonText), url: l.url }));
  const rows: Record<string, unknown>[][] = [], width = perRow(choices.map(c => c.text));
  for (let i = 0; i < choices.length; i += width) rows.push(choices.slice(i, i + width));
  if (reply.link) {
    return { inline_keyboard: [[{ text: clip(reply.link.label, TELEGRAM_LIMITS.buttonText), url: reply.link.url }], ...wallets.length ? [wallets] : [], ...rows] };
  }
  if (choices.length) return { inline_keyboard: rows };
  return null;
}
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/**
 * A text with its formatting: Telegram HTML when there is something to set, the plain text otherwise. `text` is already within its limit (Telegram
 * counts the characters after parsing), so a tag is never cut. A title that is not exactly how the text begins, or a line that is not there, is left plain.
 */
function formatted(text: string, title: string | undefined, mono: readonly string[] = []): { readonly text: string; readonly parse_mode?: 'HTML' } {
  const bold = title && text.startsWith(title) ? title : '', lines = new Set(mono);
  const rest = text.slice(bold.length).split('\n').map((line, i) => (i > 0 || !bold) && line && lines.has(line) ? `<code>${escape(line)}</code>` : escape(line)).join('\n');
  return bold || rest.includes('<code>') ? { text: `${bold ? `<b>${escape(bold)}</b>` : ''}${rest}`, parse_mode: 'HTML' } : { text };
}
export function renderSendMessage(to: ChannelAddress, reply: ChannelReply): Record<string, unknown> {
  const base = { chat_id: to.value, ...formatted(clip(reply.text, TELEGRAM_LIMITS.text), reply.format?.title, reply.format?.mono), link_preview_options: { is_disabled: true } }, markup = keyboard(reply);
  return markup ? { ...base, reply_markup: markup } : base;
}
/** Whether a reply's text can be a photo caption unchanged (never clipped: a caption that would lose words is sent as text instead). */
export const captionFits = (reply: ChannelReply) => reply.text.length <= TELEGRAM_LIMITS.caption;
/** `sendPhoto` as multipart fields and the photo file: the caption is the reply's whole text, the keyboard the same as `sendMessage`'s. */
export function renderSendPhoto(to: ChannelAddress, reply: ChannelReply, image: ChannelImage): { readonly fields: Record<string, string>; readonly file: MultipartFile } {
  const markup = keyboard(reply), { text: caption, ...mode } = formatted(reply.text, reply.format?.title);
  return { fields: { chat_id: to.value, caption, ...mode, ...markup ? { reply_markup: JSON.stringify(markup) } : {} },
    file: { field: 'photo', filename: 'flofi-workflow.png', mimeType: image.mimeType, bytes: image.bytes } };
}
