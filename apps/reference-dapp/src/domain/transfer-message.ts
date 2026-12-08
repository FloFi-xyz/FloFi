// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: the optional private message a sender attaches to a token transfer ("Send 10 USDC to … with the message 'Pagamento do
 * seu caderno'"). Client-safe and pure.
 *
 * Private by construction: the message is never part of the workflow (its IR, saved plans, approval and share links, MCP or channel
 * handoffs), the transaction, its calldata or a Solana memo. It travels only from the sender's own screen to FloFi's server, which keeps it
 * sealed (`accounts/transfer-message-store.ts`) and shows it only to the sender's wallet and, once the transfer is confirmed, to the
 * recipient's (verified wallet ownership). In chat it is taken out of the sentence before the sentence goes to the assistant.
 */
import { holdsSecret } from './conversation-history';

export const TRANSFER_MESSAGE_MAX = 280;
export type TransferMessageProblem = 'EMPTY' | 'TOO_LONG' | 'CONTROL' | 'SECRET';
/** Control characters, and the bidirectional marks and overrides that could make a message read differently from what was stored. */
const BIDI = new Set([0x200E, 0x200F, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069]);
const control = (text: string) => [...text].some(char => { const code = char.codePointAt(0)!; return code < 0x20 || (code >= 0x7F && code <= 0x9F) || BIDI.has(code); });
/** The message as kept: trimmed, inner runs of spaces kept as written. */
export const transferMessageOf = (text: string) => text.trim();
export function transferMessageProblem(text: string): TransferMessageProblem | null {
  const value = transferMessageOf(text);
  if (!value) return 'EMPTY';
  if ([...value].length > TRANSFER_MESSAGE_MAX) return 'TOO_LONG';
  if (control(value)) return 'CONTROL';
  // Never keep what may be a private key or recovery phrase, as for kept conversations.
  if (holdsSecret(value)) return 'SECRET';
  return null;
}
export const TRANSFER_MESSAGE_PROBLEM_TEXT: Readonly<Record<TransferMessageProblem, string>> = {
  EMPTY: 'Write a message, or leave it empty to send without one.',
  TOO_LONG: 'A private message is at most 280 characters.',
  CONTROL: 'Remove the invisible or control characters from the message.',
  SECRET: 'This message looks like it holds a private key or recovery phrase. FloFi never keeps one: remove it.',
};

/**
 * A message written in a chat request: "with the message '…'", "with the note "…"", "com a mensagem "…"", "com a nota '…'" — the text between
 * matching quotes. Only a quoted message is taken (an unquoted "with a message" is ambiguous and left to the person). `request`: the sentence
 * without the message clause, which is what the assistant receives.
 */
const OPEN = `["'“‘«]`, CLOSE: Readonly<Record<string, string>> = { '"': '"', "'": "'", '“': '”', '‘': '’', '«': '»' };
const CLAUSE = new RegExp(`(?:^|[\\s,;]+)(?:with|w\\/|com|e)\\s+(?:(?:the|a|an|uma|o)\\s+)?(?:private\\s+|privada\\s+)?(?:message|note|memo|mensagem|nota|recado)(?:\\s+privada)?\\s*(?::|saying|dizendo|que\\s+diz)?\\s*(${OPEN})`, 'iu');
export function chatTransferMessage(text: string): { readonly request: string; readonly message: string | null } {
  const match = CLAUSE.exec(text);
  if (!match) return { request: text, message: null };
  const open = match[1]!, close = CLOSE[open] ?? open, start = match.index + match[0].length, end = text.indexOf(close, start);
  if (end < 0) return { request: text, message: null };
  const message = transferMessageOf(text.slice(start, end));
  if (!message) return { request: text, message: null };
  const request = `${text.slice(0, match.index)}${text.slice(end + close.length)}`.replace(/\s{2,}/g, ' ').replace(/\s+([.,;!?])/g, '$1').trim();
  return { request, message };
}

/** The client-side key of a message draft: the workflow and its transfer step (never stored in the workflow itself). */
export const transferMessageKey = (workflowId: string, nodeId: string) => `${workflowId}:${nodeId}`;
