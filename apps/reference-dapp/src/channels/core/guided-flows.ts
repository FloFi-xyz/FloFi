// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the guided flows a chat channel has, asked for by the agent (`domain/guided-flows.ts`): buying native Bitcoin, sending
 * it and converting it. The same checks as the web chat's; what differs is what a channel can do: a transfer or a conversion is proposed whole, with an exact
 * amount and a written address, because no wallet is connected here and no card is open. Jupiter Perps and everything read from the person's own Bitcoin
 * wallet are in the web app, and the answer says so.
 *
 * Pure: what it returns is proposed by the conversation as any other command, and signed only in FloFi by the owner's own wallet.
 */
import { formatBtc } from '../../domain/bitcoin-amount';
import { bitcoinSendTurnOf } from '../../domain/bitcoin-send-chat';
import type { BuyBitcoinTurn } from '../../domain/buy-bitcoin';
import { guidedConversion, guidedPurchase, guidedTransfer, type GuidedAsk, type GuidedEnvironment } from '../../domain/guided-flows';
import { bitcoinOriginTurnOf, type BitcoinOriginTurn } from './bitcoin-origin.ts';

type Text = Readonly<Record<'EN' | 'PT', string>>;
/** `readings`: the numbers read from words, shown beside the proposal's own notes. */
export type GuidedChannelTurn = { readonly readings: readonly string[] } & (
  /** The purchase's own turn: its question, its refusal or its command, handled as `buyBitcoinTurn`'s. */
  | { readonly kind: 'BUY'; readonly turn: BuyBitcoinTurn }
  /** Handled as `bitcoinOriginChannelTurn`'s. */
  | { readonly kind: 'CONVERT'; readonly turn: BitcoinOriginTurn }
  /** One exact transfer, as the shared grammar's sentence (FloFi's words, for `parseLocalCommand`). */
  | { readonly kind: 'SEND'; readonly sentence: string }
  | { readonly kind: 'REPLY'; readonly code: string; readonly text: Text });

export const GUIDED_CHANNEL_COPY = Object.freeze({
  /** The same words the sentence path answers with when a transfer is not exact. */
  exactTransfer: { EN: 'Enter an exact amount and one Bitcoin Mainnet address. Example: send 0.001 BTC to <address>.',
    PT: 'Informe um valor exato e um endereço Bitcoin Mainnet. Exemplo: envie 0,001 BTC para <endereço>.' },
  perps: { EN: 'Jupiter Perps is in the FloFi web app: ask for the same in its chat.', PT: 'A Jupiter Perps está no app web da FloFi: peça o mesmo no chat de lá.' },
  fee: { EN: 'The FloFi app shows the live Bitcoin network fee: ask for the same in its chat.', PT: 'O app da FloFi mostra a taxa atual da rede Bitcoin: peça o mesmo no chat de lá.' },
  feeInApp: { EN: 'You choose the network fee in FloFi, in the Review.', PT: 'Você escolhe a taxa de rede na FloFi, na Revisão.' },
  raise: { EN: 'To raise the fee of a Bitcoin transfer that is waiting, open it in the FloFi app: the new version needs your Review and signature.',
    PT: 'Para aumentar a taxa de uma transferência de Bitcoin que está aguardando, abra-a no app da FloFi: a nova versão precisa da sua Revisão e assinatura.' },
  status: { EN: 'For a request made in this chat, send “status”. The rest of your bitcoin is in the FloFi app.',
    PT: 'Para um pedido feito neste chat, envie “status”. O resto do seu bitcoin está no app da FloFi.' },
} satisfies Readonly<Record<string, Text>>);

/** The channel's turn of one call of the agent's tool. */
export function guidedChannelTurn(asked: GuidedAsk, env: GuidedEnvironment): GuidedChannelTurn {
  const reply = (code: string, text: Text): GuidedChannelTurn => ({ readings: [], kind: 'REPLY', code, text });
  switch (asked.action) {
    case 'BITCOIN_BUY': return { kind: 'BUY', ...guidedPurchase(asked, env) };
    case 'BITCOIN_CONVERT': {
      const convert = guidedConversion(asked, env);
      return { readings: convert.readings, kind: 'CONVERT', turn: bitcoinOriginTurnOf(convert.asked) };
    }
    case 'BITCOIN_SEND': {
      const send = guidedTransfer(asked, env), turn = bitcoinSendTurnOf({ intent: 'SEND', ...send.asked });
      if (turn.kind === 'REFUSED') return reply(turn.code, turn.text);
      const { amount, recipient, payments, fee } = turn.card;
      // BUILD-BITCOIN-WALLET-005: the network fee is chosen in FloFi, at the Review; said when they asked for one here.
      const readings = fee ? [...send.readings, GUIDED_CHANNEL_COPY.feeInApp[env.language]] : send.readings;
      // P04: a batch, as the shared grammar's sentence too.
      if (payments) return { readings, kind: 'SEND', sentence: `pay ${payments.map(p => `${formatBtc(p.amountSats)} BTC to ${p.recipient}`).join(', ')} on Bitcoin` };
      return amount?.kind === 'SATS' && recipient ? { readings, kind: 'SEND', sentence: `send ${formatBtc(amount.sats)} BTC on Bitcoin to ${recipient}` }
        : reply('BITCOIN_TRANSFER_EXACT_REQUIRED', GUIDED_CHANNEL_COPY.exactTransfer);
    }
    case 'BITCOIN_STATUS': return asked.about === 'FEE' ? reply('BITCOIN_FEE_IN_APP', GUIDED_CHANNEL_COPY.fee) : asked.about === 'RAISE_FEE' ? reply('BITCOIN_RAISE_FEE_IN_APP', GUIDED_CHANNEL_COPY.raise) : reply('BITCOIN_STATUS_IN_APP', GUIDED_CHANNEL_COPY.status);
    default: return reply('GUIDED_FLOW_NOT_HERE', GUIDED_CHANNEL_COPY.perps);
  }
}
