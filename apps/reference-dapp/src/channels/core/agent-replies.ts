// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a chat channel says and keeps of the things an agent asked FloFi to do itself, and how the parts of one turn become one answer. A channel only
 * answers and links: what belongs to the account is changed on its own page, by its owner. Every link is one of FloFi's own pages.
 *
 * Pure: no I/O. The lines kept for the model (`NOTED`) are in English and say what FloFi did, never whose or how much.
 */
import type { AccountAsk } from '../../domain/account-actions.ts';
import { copilotCopy } from '../../domain/copilot-messages.ts';
import { lendingCopy } from '../../domain/solana-lending-copilot.ts';
import type { ChannelLanguage } from './config.ts';
import type { ChannelReply, ReplyChoice } from './types.ts';

const COPY = {
  EN: { account: 'Your account is in the FloFi app: see it and change it there.', openPage: 'Open in FloFi', one: 'I prepare one thing at a time. Ask for the rest after this.', closed: 'That question is over. Write what you want to do.',
    leave: 'To stop receiving messages, send STOP.', stop: 'Stop messages', journey: 'That is done in FloFi. Send LINK for a fresh approval link.', code: 'To connect this chat, send only the code.',
    byNumber: 'STEPS shows this plan by number. To take one out, write “remove step 1”. To cancel it all, reply CANCEL.' },
  PT: { account: 'Sua conta está no app FloFi: veja e altere por lá.', openPage: 'Abrir no FloFi', one: 'Eu preparo uma coisa por vez. Peça o resto depois desta.', closed: 'Essa pergunta já passou. Escreva o que você quer fazer.',
    leave: 'Para parar de receber mensagens, envie PARAR.', stop: 'Parar mensagens', journey: 'Isso é feito no FloFi. Envie LINK para um novo link de aprovação.', code: 'Para conectar este chat, envie só o código.',
    byNumber: 'ETAPAS mostra este fluxo por número. Para tirar uma, escreva “remover etapa 1”. Para cancelar tudo, responda CANCELAR.' },
} as const satisfies Readonly<Record<ChannelLanguage, Readonly<Record<string, string>>>>;
export const agentCopy = (language: ChannelLanguage) => COPY[language];
/** What the history keeps of an answer that is only a link or a notice: no person reads these. */
export const NOTED = Object.freeze({
  ACCOUNT: 'Flofi said that the user\'s account is seen and changed in the FloFi app, and sent a link.', REST: 'Flofi said that the rest of the message was not done.',
  PROPOSED: 'Flofi prepared what the user wrote as an exact command and sent its approval link.', REFUSED: 'Flofi told the user why it could not prepare that. Nothing was prepared.',
  STEP_KEPT: 'Flofi kept the steps proposed so far as the plan. The next step the user describes comes after them.', STEPS_EDITED: 'Flofi changed the steps of the plan as the user asked and sent a new approval link.',
  BY_NUMBER: 'Flofi said how to take out one step of the plan by its number. The plan did not change.',
  AUTHORITY: 'Flofi said that no message here authorizes anything: the user signs in FloFi, with the approval link.', LINK: 'Flofi answered the request for an approval link.',
  PRIVATE_ASKED: '[asked for a private operation]', PRIVATE: 'Flofi said that private operations are only in the FloFi app. Nothing public was prepared for it.' });
/** No chat channel is offered the account's tools: a call that arrives anyway is answered with the page, and nothing is done. */
export const accountReply = ({ area }: AccountAsk, language: ChannelLanguage): ChannelReply => ({ text: COPY[language].account, choices: [],
  link: { label: COPY[language].openPage, url: area === 'PLANS' ? '/app/workflows' : area === 'NOTIFICATIONS' ? '/app/automations' : area === 'RECIPIENTS' || area === 'WALLETS' ? '/app/credentials' : '/app' } });

/** Whether a proposal of the engine's is the one shown with a step changed or taken out, and not a request of its own that was still open: it says so in words only it writes. */
export const revisesShown = (said: string): boolean => (['EN', 'PT'] as const).some(language => said.startsWith(copilotCopy(language).interpretedRevision('\n').split('\n')[0]!));
/**
 * Whether a proposal's note says that a value is FloFi's reading and not the person's words: a figure read from words ("mil" → 1,000 USDC), or an address, an amount, a network, a token or a lending protocol
 * their request does not write; or that they named another protocol too. `toThemselves`: a transfer to the person's own wallet, which may be the reading of a name; for a bridge that is only the default.
 */
export const readingNote = (note: string, toThemselves: boolean): boolean => note.includes(' → ') || (['EN', 'PT'] as const).some(language => { const m = copilotCopy(language);
  return note === m.addressFromEarlier || note === m.amountFromConversation || note === m.networkFromConversation || note.endsWith(m.tokenFromConversation('')) || toThemselves && note === m.connectedRecipientNote
    || note.startsWith(m.protocolBeside('\n', '').split('\n')[0]!) || ['{0} is the protocol offered in the message before yours.', '{0} is the protocol you named earlier in this conversation.'].some(said => note.endsWith(lendingCopy(language, said, ''))); });

// ── Buttons ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The most answers a typed number can name. */
const MAX_NUMBERED = 9;
/** Every question's buttons have ids of their own, so one pressed under an older message, or under the other question of the same turn (`nth`), is never taken for the same place in a newer question. */
export const askedAs = (now: number, nth = 0): string => `${Math.max(0, Math.floor(now)).toString(36)}${nth ? `-${nth}` : ''}`;
/** The answers of one question. `own`: FloFi's engine reads them; the others answer what the model asked, and it reads them. `all`: a list whose every row has to be there. */
export const choicesFor = (options: readonly string[], most: number, tag: string, { own = true, all = false, prefix = own ? 'c' : 'm' }: { readonly own?: boolean; readonly all?: boolean; readonly prefix?: string } = {}): ReplyChoice[] =>
  options.slice(0, all ? MAX_NUMBERED : most).map((label, i) => ({ id: `${prefix}${i + 1}.${tag}`, label }));
export const isModelQuestion = ({ id }: ReplyChoice): boolean => id.startsWith('m');
const question = ({ id }: ReplyChoice): string => id.replace(/\d+(?=\.|$)/, '');
/** The answers a typed number names: the ones of the newest question, which come first. */
export const numberedChoices = (choices: readonly ReplyChoice[]): readonly ReplyChoice[] => choices.filter(choice => question(choice) === question(choices[0]!));

// ── One answer of several parts ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Room under the 4096 characters of a message, as `marketMessages` leaves it. */
const JOINED = 3_900;
const plain = (reply: ChannelReply | undefined): reply is ChannelReply => Boolean(reply) && !reply!.link && !reply!.choices.length && !reply!.format && !reply!.visual && !reply!.granted;
/** The messages of each part, in order: what two parts say alike is said once, and two plain texts that fit are one message (one with a button is about its button alone). */
export function joinedReplies(parts: readonly (readonly ChannelReply[])[]): readonly ChannelReply[] {
  const out: ChannelReply[] = [];
  for (const part of parts) for (const [at, reply] of part.entries()) {
    if (!reply.choices.length && out.some(said => said.text === reply.text && said.link?.url === reply.link?.url)) continue;
    const last = out.at(-1);
    if (at === 0 && plain(last) && plain(reply) && last.text.length + reply.text.length + 2 <= JOINED) out[out.length - 1] = { ...reply, text: `${last.text}\n\n${reply.text}` };
    else out.push(reply);
  }
  return out;
}

/** As many as the engine keeps. */
const MAX_AMOUNTS = 32;
/** The figures FloFi took from a balance, which no model is told, as the store gives them back: only what is no figure at all is left out. */
export const storedAmounts = (value: unknown): readonly string[] => (Array.isArray(value) ? value : []).filter((item: unknown): item is string => typeof item === 'string' && /^\d{1,60}(?:\.\d{1,60})?$/.test(item)).slice(-MAX_AMOUNTS);
/** The most buttons a chat holds at once: the questions of one turn, or the ones of a question that is still open. */
const MAX_STORED = 32;
export const storedChoices = (value: unknown): readonly ReplyChoice[] => (Array.isArray(value) ? value : []).filter((item: unknown): item is ReplyChoice => { const { id, label } = (item ?? {}) as Partial<Record<keyof ReplyChoice, unknown>>;
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(id) && typeof label === 'string' && label.length > 0 && label.length <= 200; }).slice(0, MAX_STORED);
