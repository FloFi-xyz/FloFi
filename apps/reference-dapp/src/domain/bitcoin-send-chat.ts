// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003 (P07): the chat's native BTC transfer requests, read deterministically from the owner's words (EN/PT), never by a model.
 *
 *   "Send 0.001 BTC to bc1q…" · "Envie 10.000 satoshis para este endereço" · "Send half of my Bitcoin balance" · "Envie todo meu Bitcoin disponível"
 *   "Send BTC to Maria" (a saved Bitcoin recipient) · "Quanto custa enviar Bitcoin agora?" · "Quanto Bitcoin posso enviar?"
 *   "Mostre as confirmações da minha transferência" (after a Bitcoin transfer in this conversation)
 *
 * The answer is a live Bitcoin transfer card in the chat (`components/dashboard/bitcoin-chat-card.tsx`): it reads the spendable balance and the
 * live fee from the server, estimates the exact transaction, shows the Review and asks the owner's wallet to sign — the same server lifecycle as the wallet
 * panel. This reader only pre-fills what the owner wrote (an address, an exact amount, a share); it never invents a balance, a fee, an address or
 * a status, and nothing is sent before the owner's Review and signature.
 *
 * Native BTC only: wrapped or synthetic bitcoin (WBTC, cbBTC, tBTC) is never read as BTC, buying BTC stays with Buy Bitcoin, and BTC-origin
 * cross-chain routes or swaps (BTC → another network or asset) and Lightning are refused, not prepared.
 */
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { formatBtc, parseBitcoinAmount, type BitcoinTransferAmount } from './bitcoin-amount';
import type { BitcoinFeeChoice } from './bitcoin-fee';
import { createAuthoredBatchPayment } from './batch-payment-authoring';
import { bitcoinSendRequest, type BitcoinPaymentLine } from './bitcoin-transfer-authoring';
import { copilotRejection } from './copilot-authoring';

export type BitcoinChatLanguage = 'EN' | 'PT';
export type BitcoinChatIntent = 'SEND' | 'FEE' | 'SPENDABLE' | 'STATUS';
export type BitcoinChatCard = { readonly intent: BitcoinChatIntent; readonly recipient?: string; readonly amount?: BitcoinTransferAmount;
  /** BUILD-BITCOIN-WALLET-005: every payment of a batch (`recipient` is the first, `amount` the total), and the network fee the owner asked for. */
  readonly payments?: readonly BitcoinPaymentLine[]; readonly fee?: BitcoinFeeChoice;
  /** STATUS: opens the ways to raise the fee of the transfer that is waiting. */ readonly raiseFee?: true };
export type BitcoinChatTurn =
  | { readonly kind: 'CARD'; readonly card: BitcoinChatCard; readonly text: Readonly<Record<BitcoinChatLanguage, string>>;
      readonly notes: Readonly<Record<BitcoinChatLanguage, readonly string[]>> }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Readonly<Record<BitcoinChatLanguage, string>> };
export type SavedBitcoinRecipient = { readonly label: string; readonly address: string };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const words = (folded: string, pattern: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${pattern})(?=$|[^\\p{L}\\p{N}])`, 'u').test(folded);

const NATIVE = 'btc|bitcoin|bitcoins|satoshi|satoshis|sat|sats';
const WRAPPED = 'wbtc|cbbtc|tbtc|renbtc|btcb|lbtc|solvbtc';
const BUY = 'buy|purchase|comprar|compre|compra|compro|adquirir';
const SEND = 'send|transfer|pay|envie|enviar|envia|envio|mande|mandar|manda|transfira|transferir|transfere|pague|pagar|paga';
/** Another asset or a DeFi protocol named in the message: a request for another flow (a WBTC withdrawal, a USDC purchase), never a native BTC send. */
const OTHER_CONTEXT = 'usdc|usdt|dai|weth|usdg|pyusd|eurc|aave|kamino|jupiter|uniswap|orca|relay|lend|lending|borrow|supply|deposit|withdraw|saque|sacar|emprestimo|deposito|liquidity|liquidez|perp|perps|long|short';
const OTHER_NETWORKS = 'ethereum|eth|base|arbitrum|solana|sol|robinhood|polygon|optimism|bsc|avalanche|tron|lightning|ln|liquid|stacks|rootstock';
const SWAP = 'swap|trade|exchange|convert|sell|bridge|trocar|troque|troca|converter|converta|vender|venda|ponte';
const STATUS = 'confirmations?|confirmacoes|confirmacao|status|progress|progresso|andamento|acompanhar|track';
const FEE = 'fee|fees|taxa|taxas|cost|costs|custa|custo|custar';
const SPENDABLE = 'can i send|could i send|available|spendable|posso enviar|consigo enviar|disponivel|disponiveis';
const ALL = 'all|everything|max|maximum|entire|todo|toda|todos|tudo|maximo|inteiro';
const HALF = 'half|metade';
/** Text shaped like a Bitcoin Mainnet address (validated exactly below), or a testnet one (refused). */
const ADDRESS_LIKE = /\b(bc1[a-z0-9]{6,87}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|tb1[a-z0-9]{6,87}|bcrt1[a-z0-9]{6,87})\b/gi;
const HAS_ADDRESS = new RegExp(ADDRESS_LIKE.source, 'i');
/** An amount in another asset or in fiat ("50 USDC", "$20"): a purchase or another asset's send, never a BTC transfer amount. */
const OTHER_ASSET_AMOUNT = /(?:\d[\d.,]*\s*(?:usdc|usdt|dai|eth|weth|sol|usd|dollars?|dolares|reais|brl|euros?)\b)|(?:[$€]\s?\d)|(?:r\$\s?\d)/;

const refuse = (code: string, en: string, pt: string): BitcoinChatTurn => ({ kind: 'REFUSED', code, text: { EN: en, PT: pt } });

function amountIn(text: string, folded: string): { amount?: BitcoinTransferAmount; invalid?: true } {
  const percent = /(?:^|\s)(\d{1,3})\s?%/.exec(folded);
  if (percent) {
    const value = Number(percent[1]);
    return value >= 1 && value <= 100 ? { amount: { kind: 'PERCENT', percent: value } } : { invalid: true };
  }
  if (words(folded, HALF)) return { amount: { kind: 'PERCENT', percent: 50 } };
  const sats = /(\d[\d.,\s]*\d|\d)\s*(?:sats?|satoshis?)\b/i.exec(text);
  if (sats) { const value = parseBitcoinAmount(sats[1]!.trim(), 'SATS'); return value ? { amount: { kind: 'SATS', sats: value } } : { invalid: true }; }
  const btc = /(\d+(?:[.,]\d+)?)\s*(?:btc|bitcoins?)\b/i.exec(text);
  if (btc) { const value = parseBitcoinAmount(btc[1]!, 'BTC'); return value ? { amount: { kind: 'SATS', sats: value } } : { invalid: true }; }
  if (words(folded, ALL)) return { amount: { kind: 'PERCENT', percent: 100 } };
  return {};
}
/** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the same amount reading (BTC, sats, a percentage, half, all/max) for the chat's Bitcoin-origin conversions. */
export const bitcoinChatAmount = (text: string): { amount?: BitcoinTransferAmount; invalid?: true } => amountIn(text, fold(text));

const TEXT: Readonly<Record<BitcoinChatIntent | 'BATCH', Readonly<Record<BitcoinChatLanguage, string>>>> = {
  BATCH: {
    EN: 'Here is your Bitcoin batch: one transaction pays everyone, or no one. Check each address and amount, then Estimate: FloFi reads your spendable bitcoin and the live network fee, shows the exact Review, and you sign in your Bitcoin wallet. Nothing is sent before you sign.',
    PT: 'Aqui está o seu lote em Bitcoin: uma única transação paga todos, ou ninguém. Confira cada endereço e valor e toque em Estimar: a FloFi lê o seu bitcoin disponível e a taxa atual da rede, mostra a Revisão exata e você assina na sua carteira Bitcoin. Nada é enviado antes da sua assinatura.',
  },
  SEND: {
    EN: 'Here is your Bitcoin transfer. Check the recipient and amount, then Estimate: FloFi reads your spendable bitcoin and the live Bitcoin network fee, shows the exact Review, and you sign in your Bitcoin wallet. Nothing is sent before you sign.',
    PT: 'Aqui está a sua transferência de Bitcoin. Confira o destinatário e o valor e toque em Estimar: a FloFi lê o seu bitcoin disponível e a taxa atual da rede Bitcoin, mostra a Revisão exata e você assina na sua carteira Bitcoin. Nada é enviado antes da sua assinatura.',
  },
  FEE: {
    EN: 'The current Bitcoin network fee rate, read from the network now, is below. The exact fee of a transfer depends on the coins it spends and is shown in its Review before you sign. FloFi charges no fee on Bitcoin transfers.',
    PT: 'A taxa atual da rede Bitcoin, lida da rede agora, está abaixo. A taxa exata de uma transferência depende das moedas que ela gasta e aparece na Revisão antes de você assinar. A FloFi não cobra taxa em transferências de Bitcoin.',
  },
  SPENDABLE: {
    EN: 'Your spendable bitcoin (plain BTC only, without coins reserved by transfers in progress) and the most you can send now, after the network fee, are below.',
    PT: 'O seu bitcoin disponível (só BTC comum, sem as moedas reservadas por transferências em andamento) e o máximo que você pode enviar agora, já descontada a taxa da rede, estão abaixo.',
  },
  STATUS: {
    EN: 'Your Bitcoin transfers and their confirmations are below, read from FloFi’s record of each transfer. A transfer is complete after 6 Bitcoin confirmations.',
    PT: 'As suas transferências de Bitcoin e as confirmações delas estão abaixo, lidas do registro da FloFi de cada transferência. Uma transferência é concluída após 6 confirmações da rede Bitcoin.',
  },
};

/** One written address as a transfer recipient: its canonical Mainnet form, or why it is not one. */
function recipientOf(candidate: string): string | BitcoinChatTurn {
  if (/^(tb1|bcrt1)/i.test(candidate)) return refuse('BITCOIN_ADDRESS_NOT_MAINNET', 'That is a Bitcoin testnet address. FloFi sends native BTC on Bitcoin Mainnet only, so nothing was prepared.',
    'Esse é um endereço de testnet do Bitcoin. A FloFi envia BTC nativo só na Bitcoin Mainnet, então nada foi preparado.');
  return parseBitcoinAddress(candidate)?.address ?? refuse('BITCOIN_ADDRESS_INVALID', 'That Bitcoin address is not valid (check every character). Nothing was prepared.',
    'Esse endereço Bitcoin não é válido (confira cada caractere). Nada foi preparado.');
}
// BUILD-BITCOIN-WALLET-005 (P04): several people are paid in one transaction when each amount is written with its address.
const SEVERAL_ADDRESSES = () => refuse('BITCOIN_RECIPIENT_AMBIGUOUS', 'Your message has more than one Bitcoin address. To pay them together, write each amount with its address: pay 0.001 BTC to <address> and 0.002 BTC to <address>.',
  'A sua mensagem tem mais de um endereço Bitcoin. Para pagar todos juntos, escreva cada valor com o seu endereço: pague 0.001 BTC para <endereço> e 0.002 BTC para <endereço>.');
/** P04: every payment of one transaction, checked by the Batch Payment's own authoring (each address, exact satoshis, dust, nobody twice, eight at most). */
function batchCard(payments: readonly BitcoinPaymentLine[], fee: BitcoinFeeChoice | undefined): BitcoinChatTurn {
  try { createAuthoredBatchPayment('bitcoin-chat-batch', { network: 'Bitcoin', asset: 'BTC', payments: payments.map(p => ({ recipient: p.recipient, amount: formatBtc(p.amountSats) })) }); }
  catch (cause) { const code = cause instanceof Error ? cause.message : 'BATCH_PAYMENT_FIELDS_INVALID'; return refuse(code, copilotRejection(code, 'EN').message, copilotRejection(code, 'PT').message); }
  return { kind: 'CARD', card: { intent: 'SEND', ...bitcoinSendRequest(payments), ...fee ? { fee } : {} }, text: TEXT.BATCH, notes: { EN: [], PT: [] } };
}
const cardOf = (intent: Exclude<BitcoinChatIntent, 'SEND'>): BitcoinChatTurn => ({ kind: 'CARD', card: { intent }, text: TEXT[intent], notes: { EN: [], PT: [] } });
/** The transfer card with what is known, and what is still to fill in it. */
function transferCard(recipient: string | undefined, amount: BitcoinTransferAmount | undefined, problems: { readonly severalSaved?: boolean; readonly invalidAmount?: boolean },
  fee?: BitcoinFeeChoice): BitcoinChatTurn {
  const notes: Record<BitcoinChatLanguage, string[]> = { EN: [], PT: [] };
  if (problems.severalSaved) { notes.EN.push('More than one saved recipient matches: choose one below.'); notes.PT.push('Mais de um destinatário salvo corresponde: escolha um abaixo.'); }
  if (problems.invalidAmount) { notes.EN.push('The amount was not read: BTC has at most 8 decimal places. Enter it below.'); notes.PT.push('O valor não foi lido: o BTC tem no máximo 8 casas decimais. Informe-o abaixo.'); }
  return { kind: 'CARD', card: { intent: 'SEND', ...recipient ? { recipient } : {}, ...amount ? { amount } : {}, ...fee ? { fee } : {} }, text: TEXT.SEND, notes };
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a request already understood (`domain/guided-flows.ts`: closed values a model typed), so no words are read here. An
 * absent recipient or amount is filled in on the card, as always; `recipient` is an address the person wrote or saved, checked again here.
 */
export type BitcoinSendAsked = { readonly intent: BitcoinChatIntent; readonly recipient?: string; readonly amount?: BitcoinTransferAmount;
  readonly severalAddresses?: boolean; readonly severalSaved?: boolean; readonly invalidAmount?: boolean;
  /** BUILD-BITCOIN-WALLET-005: every payment of a batch, or that not all of them could be told from the person's own words. */
  readonly payments?: readonly BitcoinPaymentLine[]; readonly paymentsUnclear?: boolean; readonly fee?: BitcoinFeeChoice; /** They named a fee that is not a rate. */ readonly feeUnread?: boolean; readonly raiseFee?: boolean };
export function bitcoinSendTurnOf(asked: BitcoinSendAsked): BitcoinChatTurn {
  if (asked.intent !== 'SEND') { const turn = cardOf(asked.intent); return asked.raiseFee && turn.kind === 'CARD' ? { ...turn, card: { ...turn.card, raiseFee: true } } : turn; }
  if (asked.paymentsUnclear) return refuse('BITCOIN_BATCH_UNCLEAR', 'I could not match every amount to its address. Write each amount with its address, for example: 0.001 BTC to <address> and 0.002 BTC to <address>.',
    'Não consegui ligar cada valor ao seu endereço. Escreva cada valor com o seu endereço, por exemplo: 0,001 BTC para <endereço> e 0,002 BTC para <endereço>.');
  if (asked.payments) return withFeeNote(batchCard(asked.payments, asked.fee), asked.feeUnread);
  if (asked.severalAddresses) return SEVERAL_ADDRESSES();
  const recipient = asked.recipient === undefined ? undefined : recipientOf(asked.recipient);
  return withFeeNote(typeof recipient === 'object' ? recipient : transferCard(recipient, asked.amount, asked, asked.fee), asked.feeUnread);
}
/** The card opens with the standard fee, and says that the one they named was not taken. */
const withFeeNote = (turn: BitcoinChatTurn, unread: boolean | undefined): BitcoinChatTurn => unread && turn.kind === 'CARD' ? { ...turn, notes: {
  EN: [...turn.notes.EN, 'The fee was not read as a rate in sat/vB: choose it below.'], PT: [...turn.notes.PT, 'A taxa não foi lida como um valor em sat/vB: escolha abaixo.'] } } : turn;

/**
 * The chat turn for a native BTC request, or null when the message is not one (it then goes to the other readers and the Copilot unchanged).
 * `recentBitcoin`: this conversation already showed a Bitcoin transfer card, so "show my transfer's confirmations" means that transfer.
 */
export function bitcoinSendChatTurn(text: string, options: { readonly saved?: readonly SavedBitcoinRecipient[]; readonly recentBitcoin?: boolean } = {}):
  BitcoinChatTurn | null {
  const folded = fold(text);
  const native = words(folded, NATIVE);
  if (words(folded, WRAPPED) || words(folded, BUY) || words(folded, OTHER_CONTEXT) || OTHER_ASSET_AMOUNT.test(folded)) return null;
  const sending = words(folded, SEND);
  if (words(folded, STATUS) && (native || options.recentBitcoin) && (sending || /transfer|transac|envio|pagamento|payment|my|minha|meu/.test(folded)) &&
      !/\d/.test(folded.replace(ADDRESS_LIKE, ''))) return cardOf('STATUS');
  if (!native) return null;
  if (words(folded, FEE) && (sending || /quanto|how much|what/.test(folded)) && !HAS_ADDRESS.test(text)) return cardOf('FEE');
  if (/quanto|how much/.test(folded) && words(folded, SPENDABLE)) return cardOf('SPENDABLE');
  if (!sending) return null;
  // BTC → another network or asset, and Lightning, are separate future builds: refused, never prepared as an ordinary Bitcoin transfer.
  if (words(folded, SWAP) || words(folded, `(?:to|para|on|na|no|em|into|for|por|via|over|pela|pelo)\\s+(?:(?:a|o|the|rede|network)\\s+)?(?:${OTHER_NETWORKS})`))
    return refuse('BITCOIN_ORIGIN_ROUTE_UNAVAILABLE',
      'Sending BTC to another network, swapping it or using Lightning is not available. FloFi sends native BTC only to Bitcoin Mainnet addresses, so nothing was prepared.',
      'Enviar BTC para outra rede, trocá-lo ou usar a Lightning não está disponível. A FloFi envia BTC nativo só para endereços da Bitcoin Mainnet, então nada foi preparado.');

  let recipient: string | undefined, severalSaved = false;
  for (const match of text.matchAll(ADDRESS_LIKE)) {
    const checked = recipientOf(match[1]!);
    if (typeof checked === 'object') return checked;
    if (recipient && recipient !== checked) return SEVERAL_ADDRESSES();
    recipient = checked;
  }
  if (!recipient) {
    // A saved Bitcoin recipient named exactly (case- and accent-insensitive); a partial or repeated name is never guessed.
    const named = (options.saved ?? []).filter(item => item.label.trim() && words(folded, fold(item.label.trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    if (named.length === 1) recipient = named[0]!.address;
    else severalSaved = named.length > 1;
  }
  const { amount, invalid } = amountIn(text, folded);
  return transferCard(recipient, amount, { severalSaved, ...invalid ? { invalidAmount: true } : {} });
}
