// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P04): a Bitcoin-origin conversion asked for in a channel (Telegram, WhatsApp), read deterministically from the
 * owner's words in English or Portuguese, never by a model:
 *
 *   "convert 0.01 BTC to USDC on Base" · "bridge 50000 sats to ETH on Arbitrum" · "swap 0.002 BTC for SOL"
 *   "converta 0,01 BTC em SOL na Solana" · "troque 25.000 sats por USDC na Base" · "mande 0,001 BTC para a Arbitrum em USDT"
 *
 * The answer is the canonical Bitcoin-origin bridge strategy (Relay only, the verified route matrix), which the channel proposes as an approval link
 * exactly as any other proposal. An exact amount only: a percentage, half or MAX depends on the owner's own Bitcoin wallet, which is read only in FloFi,
 * so it is refused here with the way to do it. An explicit recipient is kept as written (validated for the destination network); without one, the
 * owner's connected wallet of the destination network receives it, bound in FloFi. Nothing here signs anything: the deposit is signed only in the
 * owner's own UniSat wallet, in FloFi, after its Review.
 */
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, isSolanaPublicKey, UNIVERSAL_NETWORKS, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { formatBtc, parseBitcoinAmount } from '../../domain/bitcoin-amount';
import type { StrategySpec } from '../../engine/strategy-spec';

export type BitcoinOriginLanguage = 'EN' | 'PT';
type Text = Readonly<Record<BitcoinOriginLanguage, string>>;
export type BitcoinOriginTurn =
  | { readonly kind: 'READY'; readonly spec: Extract<StrategySpec, { action: 'bridge' }>; readonly notes: Readonly<Record<BitcoinOriginLanguage, readonly string[]>> }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Text };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const CONVERT = 'convert|swap|bridge|exchange|trade|turn|sell|converta|converter|converte|convertir|troque|trocar|troca|transforme|transformar|venda|vender|faca bridge de|faca uma ponte de';
const MOVE = 'move|send|transfer|mova|mover|envie|enviar|mande|mandar|transfira|transferir|leve|levar|passe|passar';
const VERB = new RegExp(`^(?:please |por favor )?(${CONVERT}|${MOVE}) (?:(?:my|meu|meus|minha|minhas) )?`);
const UNIT = '(btc|bitcoins?|sats?|satoshis?)';
const EXACT = new RegExp(`^(\\d+(?:[.,\\s]\\d+)*) ?${UNIT}(?![a-z0-9])`);
const RELATIVE = new RegExp(`^(?:\\d{1,3} ?%|half|metade|all|max|maximum|everything|todo|toda|tudo|maximo)(?: (?:of|do|da|de))?(?: (?:my|meu|meus|minha|minhas|o|os|a|as))? ?${UNIT}(?![a-z0-9])`);
const NETWORK_WORDS: readonly (readonly [UniversalSourceNetworkKey, RegExp])[] = [
  ['arbitrum-one', /(?:^| )arbitrum(?: one)?(?= |$)/], ['base', /(?:^| )base(?: mainnet)?(?= |$)/], ['ethereum', /(?:^| )(?:ethereum|eth mainnet)(?= |$)/],
  ['solana', /(?:^| )solana(?= |$)/], ['robinhood', /(?:^| )robinhood(?: chain)?(?= |$)/]];
const ASSET_WORDS: readonly (readonly [string, RegExp])[] = [['ETH', /(?:^| )(?:eth|ether)(?= |$)/], ['USDC', /(?:^| )usdc(?= |$)/], ['USDT', /(?:^| )usdt(?= |$)/],
  ['SOL', /(?:^| )sol(?= |$)/], ['USDG', /(?:^| )usdg(?= |$)/]];
/** Anything shaped like an address (validated below against the destination network); a Bitcoin address is never a destination recipient here. */
const ADDRESS_LIKE = /(?:^|[\s:])(0x[0-9a-fA-F]{40}|bc1[0-9a-z]{6,87}|tb1[0-9a-z]{6,87}|[1-9A-HJ-NP-Za-km-z]{32,44})(?=$|[\s.,;!?])/g;
const DESTINATIONS = (Object.keys(BITCOIN_ORIGIN_RELAY_OUTPUTS) as UniversalSourceNetworkKey[]);
const list = (values: readonly string[], language: BitcoinOriginLanguage) => values.length < 2 ? values.join('')
  : `${values.slice(0, -1).join(', ')} ${language === 'PT' ? 'ou' : 'or'} ${values.at(-1)}`;
const refuse = (code: string, en: string, pt: string): BitcoinOriginTurn => ({ kind: 'REFUSED', code, text: { EN: en, PT: pt } });
const EXAMPLE: Text = { EN: 'For example: convert 0.01 BTC to USDC on Base.', PT: 'Por exemplo: converta 0,01 BTC em USDC na Base.' };

/**
 * The channel turn of a Bitcoin-origin conversion, or null when the message is not one (it then goes to the other readers unchanged: a native BTC send
 * to a Bitcoin address, Buy Bitcoin with another asset, the exact grammar, the Copilot).
 */
export function bitcoinOriginChannelTurn(raw: string): BitcoinOriginTurn | null {
  const folded = fold(raw), verb = VERB.exec(folded);
  if (!verb) return null;
  const rest = folded.slice(verb[0].length), converting = new RegExp(`^(?:${CONVERT})$`).test(verb[1]!);
  const relative = RELATIVE.exec(rest), exact = relative ? null : EXACT.exec(rest);
  if (!relative && !exact) return null;
  const tail = rest.slice((relative ?? exact)![0].length).replace(ADDRESS_LIKE, ' ');
  const networks = NETWORK_WORDS.filter(([, pattern]) => pattern.test(` ${tail} `)).map(([key]) => key);
  const assets = ASSET_WORDS.filter(([, pattern]) => pattern.test(` ${tail} `)).map(([symbol]) => symbol);
  // A plain send of BTC with no other network or asset is a native BTC transfer (its own reader), never a conversion.
  if (!networks.length && !assets.length) return converting ? refuse('BITCOIN_ORIGIN_DESTINATION_REQUIRED',
    `Name the network and the asset to receive. ${EXAMPLE.EN}`, `Informe a rede e o ativo a receber. ${EXAMPLE.PT}`) : null;
  if (relative) return refuse('BITCOIN_ORIGIN_EXACT_AMOUNT_REQUIRED',
    `A share of your bitcoin (a percentage, half or MAX) depends on your own Bitcoin wallet, which FloFi reads only in the app: choose it in FloFi's Bridge from Bitcoin, ` +
      `or send an exact amount here. ${EXAMPLE.EN}`,
    `Uma parte do seu bitcoin (uma porcentagem, metade ou o MÁXIMO) depende da sua própria carteira Bitcoin, que a FloFi lê só no app: escolha no Bridge do Bitcoin da FloFi, ` +
      `ou envie um valor exato aqui. ${EXAMPLE.PT}`);
  const [, written, unit] = exact!;
  const sats = /^sat/.test(unit!) ? parseBitcoinAmount(written!, 'SATS')
    // "1,000 BTC" or "1.000 BTC" could be a thousand or one: never guessed.
    : /^[1-9][0-9]{0,2}[.,][0-9]{3}$/.test(written!) ? 'AMBIGUOUS' : parseBitcoinAmount(written!, 'BTC');
  if (sats === 'AMBIGUOUS') return refuse('BITCOIN_AMOUNT_AMBIGUOUS', 'Write the BTC amount without thousands separators (for example 0.01 or 1000).',
    'Escreva o valor em BTC sem separador de milhar (por exemplo 0,01 ou 1000).');
  if (!sats) return refuse('BITCOIN_TRANSFER_AMOUNT_INVALID', 'That BTC amount is not valid: BTC has at most 8 decimal places (1 sat = 0.00000001 BTC).',
    'Esse valor em BTC não é válido: o BTC tem no máximo 8 casas decimais (1 sat = 0,00000001 BTC).');
  if (networks.length > 1 || assets.length > 1) return refuse('BITCOIN_ORIGIN_DESTINATION_AMBIGUOUS',
    `Name one destination network and one asset. ${EXAMPLE.EN}`, `Informe uma única rede de destino e um único ativo. ${EXAMPLE.PT}`);
  const asset = assets[0];
  const candidates = networks.length ? networks : DESTINATIONS.filter(key => BITCOIN_ORIGIN_RELAY_OUTPUTS[key].some(o => o.symbol === asset));
  if (candidates.length !== 1) {
    const names = candidates.map(key => UNIVERSAL_NETWORKS[key].name);
    return refuse('BITCOIN_ORIGIN_NETWORK_REQUIRED', `Which network should receive the ${asset}: ${list(names, 'EN')}? ${EXAMPLE.EN}`,
      `Em qual rede você quer receber o ${asset}: ${list(names, 'PT')}? ${EXAMPLE.PT}`);
  }
  const destination = candidates[0]!, network = UNIVERSAL_NETWORKS[destination], outputs = BITCOIN_ORIGIN_RELAY_OUTPUTS[destination];
  const output = asset ? outputs.find(o => o.symbol === asset) : outputs.find(o => o.kind === 'NATIVE');
  if (!output) return refuse('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED', `From Bitcoin, FloFi delivers ${list(outputs.map(o => o.symbol), 'EN')} on ${network.name}.`,
    `A partir do Bitcoin, a FloFi entrega ${list(outputs.map(o => o.symbol), 'PT')} na ${network.name}.`);
  // The recipient, kept exactly as written (Solana keys are case-sensitive); FloFi never guesses or substitutes one.
  const addresses = [...new Set([...raw.matchAll(ADDRESS_LIKE)].map(match => match[1]!))];
  if (addresses.length > 1) return refuse('UNIVERSAL_RECIPIENT_AMBIGUOUS', 'Your message has more than one address. Send to one recipient at a time.',
    'A sua mensagem tem mais de um endereço. Envie para um destinatário de cada vez.');
  const recipient = addresses[0];
  if (recipient !== undefined && (network.ecosystem === 'EVM' ? !/^0x[0-9a-fA-F]{40}$/.test(recipient) : !isSolanaPublicKey(recipient)))
    return refuse('UNIVERSAL_RECIPIENT_INVALID', `That is not a valid ${network.name} address for the ${output.symbol}. Nothing was prepared.`,
      `Esse não é um endereço válido da ${network.name} para o ${output.symbol}. Nada foi preparado.`);
  const amount = formatBtc(sats);
  const wallet = network.ecosystem === 'EVM' ? 'EVM' : 'Solana';
  return { kind: 'READY', spec: { version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: destination, asset: 'BTC', outputAsset: output.symbol, amount,
    routing: 'relay', ...recipient !== undefined ? { recipient } : {} },
  notes: {
    EN: [`${amount} BTC from your own Bitcoin wallet (UniSat) → ${output.symbol} on ${network.name}, through Relay. You review the live quote and sign the deposit in FloFi; nothing is signed here.`,
      recipient !== undefined ? `Recipient on ${network.name}: ${recipient}.` : `Your ${wallet} wallet connected in FloFi receives the ${output.symbol}.`],
    PT: [`${amount} BTC da sua própria carteira Bitcoin (UniSat) → ${output.symbol} na ${network.name}, pela Relay. Você revisa a cotação ao vivo e assina o depósito na FloFi; nada é assinado aqui.`,
      recipient !== undefined ? `Destinatário na ${network.name}: ${recipient}.` : `A sua carteira ${wallet} conectada na FloFi recebe o ${output.symbol}.`] } };
}
