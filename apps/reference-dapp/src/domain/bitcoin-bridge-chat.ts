// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): the chat's Bitcoin-origin conversions, read deterministically from the owner's words (EN/PT), never
 * by a model.
 *
 *   "Convert 0.01 BTC to SOL" · "Bridge 50000 sats to USDC on Base" · "Swap half my bitcoin for ETH on Arbitrum" · "Send all my BTC to Solana as USDT"
 *   "Converta metade do meu Bitcoin em SOL" · "Trocar 0,005 BTC por USDC na Base" · "Ponte de 20% do meu BTC para USDG na Robinhood"
 *   "Status of my bitcoin bridge" · "Como está minha conversão de bitcoin?"
 *
 * Only the verified route matrix (`BITCOIN_ORIGIN_RELAY_OUTPUTS`: native BTC through Relay) is offered. A destination asset that exists on one
 * network only names it (SOL → Solana, USDG → Robinhood Chain); one that exists on several (ETH, USDC, USDT) is asked, listing only verified
 * networks; a network without an asset receives its native coin, stated in the notes. The recipient is an address the owner wrote, or the owner's
 * connected wallet of the destination ecosystem (asked for when none is connected, never assumed).
 *
 * The answer is a live card (`components/dashboard/bitcoin-bridge-chat-card.tsx`) that runs the existing Bridge from Bitcoin lifecycle with this
 * request locked: Relay's genuine quote, the Review, the owner's explicit approval and signature in UniSat, the verified broadcast, the status and
 * the explorer links. This reader prepares nothing financial; it never invents a balance, a quote, a fee, an address or a status.
 *
 * Native "send bitcoin" requests (to a Bitcoin address), buying BTC, wrapped bitcoin and Lightning keep their own readers.
 */
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, UNIVERSAL_NETWORKS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, UNIVERSAL_SOURCE_NETWORK_KEYS, type BitcoinOriginOutput,
  type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { formatBtc, parseBitcoinAmount, type BitcoinTransferAmount } from './bitcoin-amount';
import { bitcoinChatAmount } from './bitcoin-send-chat';
import { bitcoinOriginDestinationEcosystem, type BitcoinOriginLockedRequest } from './bitcoin-bridge-authoring';
import { checkDestinationAddress } from './destination-wallet';

export type BitcoinBridgeChatLanguage = 'EN' | 'PT';
type Copy = Readonly<Record<BitcoinBridgeChatLanguage, string>>;
export type BitcoinOriginSymbol = BitcoinOriginOutput['symbol'];
/** A live card under the chat message: a locked Bitcoin-origin bridge, or the account's latest one (status). */
export type BitcoinBridgeChatCard =
  | { readonly intent: 'BRIDGE'; readonly destination: UniversalSourceNetworkKey; readonly symbol: BitcoinOriginSymbol; readonly request: BitcoinOriginLockedRequest }
  | { readonly intent: 'STATUS' };
/** A request waiting for one field FloFi asked for (the network, the amount or the receiving address). */
export type BitcoinBridgeOpen = { readonly field: 'network' | 'amount' | 'recipient'; readonly networks: readonly UniversalSourceNetworkKey[];
  readonly symbol?: BitcoinOriginSymbol; readonly destination?: UniversalSourceNetworkKey; readonly amount?: BitcoinTransferAmount; readonly recipient?: string;
  readonly slippageBps?: number; /** They named who receives it and FloFi could not identify them: an address answers it, never their own wallet. */ readonly askRecipient?: true };
export type BitcoinBridgeChatTurn =
  | { readonly kind: 'CARD'; readonly card: BitcoinBridgeChatCard; readonly text: Copy; readonly notes: Readonly<Record<BitcoinBridgeChatLanguage, readonly string[]>> }
  | { readonly kind: 'ASK'; readonly open: BitcoinBridgeOpen; readonly text: Copy; readonly options: readonly string[] }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Copy };
/** The owner's connected wallets that can receive (EVM and Solana public addresses), as the conversation knows them. */
export type BitcoinBridgeConnected = { readonly EVM?: string | null; readonly SOLANA?: string | null };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const words = (folded: string, pattern: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${pattern})(?=$|[^\\p{L}\\p{N}])`, 'u').test(folded);
const at = (folded: string, pattern: string) => { const m = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${pattern})(?=$|[^\\p{L}\\p{N}])`, 'u').exec(folded); return m ? m.index + m[0].length - m[1]!.length : -1; };

const NATIVE = 'btc|bitcoin|bitcoins|satoshi|satoshis|sat|sats';
const WRAPPED = 'wbtc|cbbtc|tbtc|renbtc|btcb|lbtc|solvbtc';
const BUY = 'buy|purchase|comprar|compre|compra|compro|adquirir';
/** DeFi protocols and operations: another flow (a WBTC withdrawal, a supply), never a Bitcoin-origin conversion. */
const OTHER_FLOW = 'aave|kamino|jupiter|uniswap|orca|lend|lending|borrow|supply|deposit|withdraw|saque|sacar|emprestimo|deposito|liquidity|liquidez|perp|perps|long|short|stake|staking|pool';
/** Lightning and Bitcoin sidechains stay with the native send reader, which refuses them. */
const LAYER_TWO = 'lightning|ln|liquid|stacks|rootstock|rsk';
const CONVERT = 'convert|converting|swap|exchange|trade|sell|bridge|turn|change|trocar|troque|troca|troco|converter|converta|converte|convertir|vender|venda|vende|ponte';
const MOVE = 'send|transfer|move|envie|enviar|envia|mande|mandar|manda|transfira|transferir|transfere|mover|mova|levar|leve|passar|passe';
/** A short reply after FloFi asked for the receiving wallet: the owner connected it. */
const CONFIRM = 'done|ok|okay|ready|connected|continue|go|yes|pronto|feito|conectei|conectado|conectada|continuar|continua|segue|sim';
const STATUS = 'status|progress|progresso|andamento|acompanhar|acompanhe|track|tracking|where is|wheres|onde esta|como esta|como vai|chegou|arrived|delivered|entregue';
const BRIDGE_WORDS = 'bridge|bridges|ponte|pontes|conversion|conversions|conversao|conversoes|convert|swap|troca|trocas|exchange|relay|order|ordem|delivery|entrega';
const ASSETS: Readonly<Record<string, BitcoinOriginSymbol>> = { eth: 'ETH', ether: 'ETH', sol: 'SOL', usdc: 'USDC', usdt: 'USDT', tether: 'USDT', usdg: 'USDG' };
const UNSUPPORTED_ASSETS = 'dai|weth|pyusd|eurc|arb|op|bonk|jup|wif|ray|link|uni|pol|matic|avax|bnb|doge|xrp|ada|trx|ton|usde|frax|tusd|busd|cbeth|steth|wsteth|reth|jitosol|msol|pepe|shib|aero';
const NETWORKS: readonly { readonly key: UniversalSourceNetworkKey; readonly pattern: string }[] = [
  { key: 'arbitrum-one', pattern: 'arbitrum one|arbitrum' }, { key: 'robinhood', pattern: 'robinhood chain|robinhood' }, { key: 'ethereum', pattern: 'ethereum mainnet|ethereum' },
  { key: 'base', pattern: 'base' }, { key: 'solana', pattern: 'solana' }];
const UNSUPPORTED_NETWORKS = 'polygon|optimism|bsc|binance|avalanche|tron|zksync|linea|scroll|blast|mantle|sui|aptos|celo|gnosis|fantom|sonic|unichain|hyperliquid|berachain';
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/, SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** An amount in another asset or in fiat ("100 USDC", "$20"): an exact output or another flow, never a BTC amount to convert. */
const OTHER_ASSET_AMOUNT = /(?:\d[\d.,]*\s*(?:usdc|usdt|usdg|dai|eth|weth|sol|usd|dollars?|dolares|reais|brl|euros?)\b)|(?:[$€]\s?\d)|(?:r\$\s?\d)/;
const SLIPPAGE = /(?:(\d+(?:[.,]\d+)?)\s?%\s*(?:de\s+)?(?:slippage|deslizamento))|(?:(?:slippage|deslizamento)\s*(?:de\s+|of\s+)?(\d+(?:[.,]\d+)?)\s?%)|(?:(?:slippage|deslizamento)\s*(?:de\s+|of\s+)?(\d+)\s?bps)/;

const refuse = (code: string, en: string, pt: string): Extract<BitcoinBridgeChatTurn, { kind: 'REFUSED' }> => ({ kind: 'REFUSED', code, text: { EN: en, PT: pt } });
const outputsOf = (key: UniversalSourceNetworkKey) => BITCOIN_ORIGIN_RELAY_OUTPUTS[key];
/** Where FloFi delivers this asset from Bitcoin; nowhere, one it does not deliver. */
export const networksOf = (symbol: string | undefined): readonly UniversalSourceNetworkKey[] => UNIVERSAL_SOURCE_NETWORK_KEYS.filter(key => outputsOf(key).some(o => o.symbol === symbol));
const nameOf = (key: UniversalSourceNetworkKey) => UNIVERSAL_NETWORKS[key].name;
const list = (items: readonly string[], and: string) => items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}`;
/** "Ethereum (ETH, USDC), Base (ETH, USDC), …": the verified matrix, read from the contract (never a hand-kept list). */
const supported = (and: string) => list(UNIVERSAL_SOURCE_NETWORK_KEYS.map(key => `${nameOf(key)} (${outputsOf(key).map(o => o.symbol).join(', ')})`), and);
const unsupported = (code: string, en: string, pt: string) => refuse(code,
  `${en} is not available from Bitcoin. From Bitcoin, FloFi converts native BTC through Relay to ${supported('and')}. Nothing was prepared.`,
  `${pt} não está disponível a partir do Bitcoin. A partir do Bitcoin, a FloFi converte BTC nativo pela Relay para ${supported('e')}. Nada foi preparado.`);
const short = (address: string) => address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
function amountCopy(amount: BitcoinTransferAmount): Copy {
  if (amount.kind === 'SATS') { const btc = formatBtc(amount.sats); return { EN: `${btc} BTC`, PT: `${btc.replace('.', ',')} BTC` }; }
  if (amount.percent === 100) return { EN: 'all your spendable bitcoin (max)', PT: 'todo o seu bitcoin disponível (máximo)' };
  if (amount.percent === 50) return { EN: 'half of your spendable bitcoin', PT: 'metade do seu bitcoin disponível' };
  return { EN: `${amount.percent}% of your spendable bitcoin`, PT: `${amount.percent}% do seu bitcoin disponível` };
}

type Reading = { readonly symbol?: BitcoinOriginSymbol; readonly destination?: UniversalSourceNetworkKey; readonly amount?: BitcoinTransferAmount; readonly invalidAmount?: true;
  readonly recipient?: string; readonly slippageBps?: number; readonly askRecipient?: true };

/**
 * The chat turn for a Bitcoin-origin conversion or its status, or null when the message is not one (it then goes to the native send reader, Buy
 * Bitcoin, the other readers and the Copilot unchanged). `open`: the request FloFi asked one field of; `recentBridge`: this conversation just showed
 * a Bitcoin-origin card (so "how is my conversion?" means it); `connected`: the owner's connected receiving wallets.
 */
export function bitcoinBridgeChatTurn(text: string, options: { readonly open?: BitcoinBridgeOpen | null; readonly recentBridge?: boolean;
  readonly connected?: BitcoinBridgeConnected } = {}): BitcoinBridgeChatTurn | null {
  const connected = options.connected ?? {};
  const fresh = read(text, Boolean(options.recentBridge));
  if (fresh) return fresh.kind === 'TURN' ? fresh.turn : complete(fresh.reading, connected);
  return options.open ? answer(text, options.open, connected) : null;
}

/** Whether the words name a network FloFi does not deliver to from Bitcoin. */
export const namesUnavailableNetwork = (text: string): boolean => words(fold(text), UNSUPPORTED_NETWORKS);
/** The bitcoin origin's own refusals, shared by the words' reader and the typed entry. */
const SEVERAL_RECIPIENTS = () => refuse('BITCOIN_BRIDGE_RECIPIENT_AMBIGUOUS', 'Your message has more than one receiving address. Convert to one address at a time. Nothing was prepared.',
  'A sua mensagem tem mais de um endereço de recebimento. Converta para um endereço de cada vez. Nada foi preparado.');
export const bitcoinSlippageRefusal = (bps: number): Extract<BitcoinBridgeChatTurn, { kind: 'REFUSED' }> | null => Number.isInteger(bps) && bps >= 1 && bps <= UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS ? null
  : refuse('BITCOIN_BRIDGE_SLIPPAGE_OUT_OF_RANGE', `Slippage must be between 0.01% and ${UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS / 100}%. Nothing was prepared.`,
    `O slippage deve ficar entre 0,01% e ${UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS / 100}%. Nada foi preparado.`);
const statusCard = (): BitcoinBridgeChatTurn => ({ kind: 'CARD', card: { intent: 'STATUS' }, text: {
  EN: 'Your latest bridge from Bitcoin is below, read from FloFi’s record: the Bitcoin deposit, Relay’s order, the delivery or refund and the explorer links. FloFi keeps checking it until it settles.',
  PT: 'A sua conversão mais recente a partir do Bitcoin está abaixo, lida do registro da FloFi: o depósito em Bitcoin, a ordem da Relay, a entrega ou o reembolso e os links dos exploradores. A FloFi continua verificando até a conclusão.' },
  notes: { EN: [], PT: [] } });
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a request already understood (`domain/guided-flows.ts`: closed values a model typed), so no words are read here. What
 * the person did not settle is absent and asked, as always. `asset` is the symbol to receive; `recipient` is an address the person wrote or saved. With
 * `askRecipient` they named someone FloFi could not identify: the connected wallet is never taken in their place, the address is asked, also once the other
 * questions are answered. `askAsset`: the asset is not settled, and the network's own coin is never taken for it.
 */
export type BitcoinBridgeAsked = { readonly intent: 'STATUS' } | { readonly intent: 'BRIDGE'; readonly asset?: string; readonly destination?: UniversalSourceNetworkKey;
  readonly amount?: BitcoinTransferAmount; readonly invalidAmount?: boolean; readonly recipient?: string; readonly severalRecipients?: boolean; readonly askRecipient?: boolean;
  readonly askAsset?: boolean; readonly slippageBps?: number };
export function bitcoinBridgeTurnOf(asked: BitcoinBridgeAsked, connected: BitcoinBridgeConnected = {}): BitcoinBridgeChatTurn {
  if (asked.intent === 'STATUS') return statusCard();
  const written = asked.asset?.toUpperCase(), symbol = UNIVERSAL_SOURCE_NETWORK_KEYS.flatMap(key => outputsOf(key)).find(output => output.symbol === written)?.symbol;
  if (written && !symbol) return unsupported('BITCOIN_BRIDGE_ASSET_UNSUPPORTED', written, written);
  if (asked.askAsset) return refuse('BITCOIN_BRIDGE_ASSET_REQUIRED', 'Name the asset to receive. For example: convert 0.01 BTC to USDC on Base.', 'Informe o ativo a receber. Por exemplo: converta 0,01 BTC em USDC na Base.');
  if (asked.severalRecipients) return SEVERAL_RECIPIENTS();
  const slippage = asked.slippageBps === undefined ? null : bitcoinSlippageRefusal(asked.slippageBps);
  return slippage ?? complete({ ...symbol ? { symbol } : {}, ...asked.destination ? { destination: asked.destination } : {}, ...asked.amount ? { amount: asked.amount } : {},
    ...asked.invalidAmount ? { invalidAmount: true } : {}, ...asked.recipient ? { recipient: asked.recipient } : {}, ...asked.slippageBps !== undefined ? { slippageBps: asked.slippageBps } : {},
    ...asked.askRecipient && !asked.recipient ? { askRecipient: true } : {} }, connected);
}

type Read = { readonly kind: 'TURN'; readonly turn: BitcoinBridgeChatTurn } | { readonly kind: 'READING'; readonly reading: Reading };
/** A new request (or a status question) read from the message alone; null when it is neither. */
function read(text: string, recentBridge: boolean): Read | null {
  const addresses = text.split(/[\s,;()<>"'`]+/).map(token => token.replace(/[.!?:]+$/, '')).filter(token => EVM_ADDRESS.test(token) || SOLANA_ADDRESS.test(token));
  let folded = fold(text);
  for (const address of addresses) folded = folded.split(address.toLowerCase()).join(' ');
  const native = words(folded, NATIVE);
  if (words(folded, WRAPPED) || words(folded, BUY) || words(folded, OTHER_FLOW) || words(folded, LAYER_TWO)) return null;
  const slippageMatch = SLIPPAGE.exec(folded);
  const unslipped = slippageMatch ? folded.replace(slippageMatch[0], ' ') : folded;
  if (OTHER_ASSET_AMOUNT.test(unslipped)) return null;
  const converting = words(folded, CONVERT), moving = words(folded, MOVE);
  // Status: "status of my bitcoin bridge", "como está minha conversão de bitcoin" (or, after a Bitcoin-origin card, "como está minha conversão?").
  if (words(folded, STATUS) && words(folded, BRIDGE_WORDS) && (native || recentBridge) && !/\d/.test(unslipped))
    return { kind: 'TURN', turn: statusCard() };
  if (!native || (!converting && !moving)) return null;
  const btcAt = at(folded, NATIVE);
  // The destination: a verified asset, an unsupported asset, a verified network or an unsupported network named AFTER the bitcoin it converts.
  const assetHits = Object.keys(ASSETS).map(word => ({ word, index: at(folded, word) })).filter(hit => hit.index >= 0).sort((a, b) => a.index - b.index);
  const networkHits = NETWORKS.map(n => ({ key: n.key, index: at(folded, n.pattern) })).filter(hit => hit.index >= 0).sort((a, b) => a.index - b.index);
  const otherAsset = at(folded, UNSUPPORTED_ASSETS), otherNetwork = at(folded, UNSUPPORTED_NETWORKS);
  const first = Math.min(...[...assetHits.map(h => h.index), ...networkHits.map(h => h.index), otherAsset, otherNetwork].filter(index => index >= 0), Infinity);
  // "Convert 100 USDC to BTC", "Bridge USDC to Bitcoin": bitcoin is the destination (Buy Bitcoin), never this reader's.
  if (first !== Infinity && first < btcAt) return null;
  if (words(folded, 'li\\.?fi|mayan')) return { kind: 'TURN', turn: refuse('BITCOIN_BRIDGE_PROVIDER_UNSUPPORTED',
    'From Bitcoin, FloFi converts native BTC through Relay only. Ask again without naming another provider. Nothing was prepared.',
    'A partir do Bitcoin, a FloFi converte BTC nativo somente pela Relay. Peça de novo sem citar outro provedor. Nada foi preparado.') };
  if (otherNetwork >= 0) { const name = new RegExp(`(?:${UNSUPPORTED_NETWORKS})`, 'u').exec(folded.slice(otherNetwork))![0];
    const shown = name[0]!.toUpperCase() + name.slice(1); return { kind: 'TURN', turn: unsupported('BITCOIN_BRIDGE_NETWORK_UNSUPPORTED', shown, shown) }; }
  if (otherAsset >= 0) { const shown = new RegExp(`(?:${UNSUPPORTED_ASSETS})`, 'u').exec(folded.slice(otherAsset))![0].toUpperCase();
    return { kind: 'TURN', turn: unsupported('BITCOIN_BRIDGE_ASSET_UNSUPPORTED', shown, shown) }; }
  // "USDC on ETH": a second asset word right after on/na/no names the network (ETH → Ethereum, SOL → Solana).
  const assets = [...new Set(assetHits.map(hit => ASSETS[hit.word]!))];
  let networks = networkHits.map(hit => hit.key);
  if (assets.length > 1) {
    const named = assetHits.find(hit => (hit.word === 'eth' || hit.word === 'sol') && /(?:^|\s)(?:on|na|no)\s+$/.test(folded.slice(0, hit.index)));
    if (named) { networks = [...new Set([named.word === 'eth' ? 'ethereum' as const : 'solana' as const, ...networks])]; assets.splice(assets.indexOf(ASSETS[named.word]!), 1); }
  }
  if (assets.length > 1) return { kind: 'TURN', turn: refuse('BITCOIN_BRIDGE_ASSET_AMBIGUOUS', 'Your message names more than one asset to receive. Convert to one asset at a time. Nothing was prepared.',
    'A sua mensagem cita mais de um ativo para receber. Converta para um ativo de cada vez. Nada foi preparado.') };
  if (new Set(networks).size > 1) return { kind: 'TURN', turn: refuse('BITCOIN_BRIDGE_NETWORK_AMBIGUOUS', 'Your message names more than one destination network. Convert to one network at a time. Nothing was prepared.',
    'A sua mensagem cita mais de uma rede de destino. Converta para uma rede de cada vez. Nada foi preparado.') };
  const symbol = assets[0], destination = networks[0];
  const { amount, invalid } = bitcoinChatAmount(slippageMatch ? text.replace(new RegExp(slippageMatch[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ') : text);
  // A plain "send 0.01 BTC" (no destination asset or network) is a native transfer; only a conversion with an amount asks where it goes.
  if (!symbol && !destination && !(converting && (amount || invalid))) return null;
  if (addresses.length > 1 && new Set(addresses.map(a => EVM_ADDRESS.test(a) ? a.toLowerCase() : a)).size > 1) return { kind: 'TURN', turn: SEVERAL_RECIPIENTS() };
  let slippageBps: number | undefined;
  if (slippageMatch) {
    const bps = slippageMatch[3] ? Number(slippageMatch[3]) : Math.round(Number((slippageMatch[1] ?? slippageMatch[2])!.replace(',', '.')) * 100);
    const refused = bitcoinSlippageRefusal(bps);
    if (refused) return { kind: 'TURN', turn: refused };
    slippageBps = bps;
  }
  return { kind: 'READING', reading: { ...symbol ? { symbol } : {}, ...destination ? { destination } : {}, ...amount ? { amount } : {}, ...invalid ? { invalidAmount: true } : {},
    ...addresses[0] ? { recipient: addresses[0] } : {}, ...slippageBps !== undefined ? { slippageBps } : {} } };
}

/** The owner's answer to the one field FloFi asked for; null when the message does not answer it (it is then read as a new message). */
function answer(text: string, open: BitcoinBridgeOpen, connected: BitcoinBridgeConnected): BitcoinBridgeChatTurn | null {
  const folded = fold(text).trim(), base: Reading = { ...open.symbol ? { symbol: open.symbol } : {}, ...open.destination ? { destination: open.destination } : {},
    ...open.amount ? { amount: open.amount } : {}, ...open.recipient ? { recipient: open.recipient } : {}, ...open.slippageBps !== undefined ? { slippageBps: open.slippageBps } : {},
    ...open.askRecipient ? { askRecipient: true } : {} };
  if (open.field === 'network') {
    const key = open.networks.find(network => words(folded, NETWORKS.find(n => n.key === network)!.pattern) || fold(nameOf(network)) === folded);
    return key ? complete({ ...base, destination: key }, connected) : null;
  }
  if (open.field === 'amount') {
    const bare = /^\d+(?:[.,]\d+)?$/.test(folded) ? parseBitcoinAmount(folded, 'BTC') : null;
    const { amount, invalid } = bare ? { amount: { kind: 'SATS' as const, sats: bare }, invalid: undefined } : bitcoinChatAmount(text);
    if (invalid) return refuse('BITCOIN_TRANSFER_AMOUNT_INVALID', 'That amount was not read: BTC has at most 8 decimal places, and a percentage is 1 to 100. Nothing was prepared.',
      'Esse valor não foi lido: o BTC tem no máximo 8 casas decimais, e uma porcentagem vai de 1 a 100. Nada foi preparado.');
    return amount ? complete({ ...base, amount }, connected) : null;
  }
  // The receiving address: one written now, or a wallet connected since FloFi asked (a short reply such as "done" or "conectei").
  const address = text.split(/\s+/).map(token => token.replace(/[.!?:,;]+$/, '')).find(token => EVM_ADDRESS.test(token) || SOLANA_ADDRESS.test(token));
  if (address) return complete({ ...base, recipient: address }, connected);
  return !open.askRecipient && folded.split(/\s+/).length <= 4 && words(folded, CONFIRM) ? complete(base, connected, true) : null;
}

/** A reading with every field FloFi needs: the card, or the one question still open. */
function complete(reading: Reading, connected: BitcoinBridgeConnected, retry = false): BitcoinBridgeChatTurn {
  if (reading.invalidAmount && !reading.amount) return refuse('BITCOIN_TRANSFER_AMOUNT_INVALID',
    'The amount was not read: BTC has at most 8 decimal places, and a percentage is 1 to 100. Ask again with the amount. Nothing was prepared.',
    'O valor não foi lido: o BTC tem no máximo 8 casas decimais, e uma porcentagem vai de 1 a 100. Peça de novo com o valor. Nada foi preparado.');
  const { symbol, destination } = reading;
  const keep = { ...reading.amount ? { amount: reading.amount } : {}, ...reading.recipient ? { recipient: reading.recipient } : {},
    ...reading.slippageBps !== undefined ? { slippageBps: reading.slippageBps } : {}, ...reading.askRecipient && !reading.recipient ? { askRecipient: true as const } : {} };
  if (symbol && destination && !outputsOf(destination).some(o => o.symbol === symbol))
    return unsupported('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED', `${symbol} on ${nameOf(destination)}`, `${symbol} na rede ${nameOf(destination)}`);
  if (!destination) {
    const networks = symbol ? networksOf(symbol) : UNIVERSAL_SOURCE_NETWORK_KEYS;
    if (networks.length === 1) return complete({ ...reading, destination: networks[0]! }, connected, retry);
    const names = networks.map(nameOf);
    return { kind: 'ASK', open: { field: 'network', networks, ...symbol ? { symbol } : {}, ...keep }, options: names, text: symbol ? {
      EN: `Which network should receive the ${symbol}? From Bitcoin, FloFi delivers ${symbol} on ${list(names, 'and')}.`,
      PT: `Em qual rede você quer receber o ${symbol}? A partir do Bitcoin, a FloFi entrega ${symbol} na ${list(names, 'e')}.` } : {
      EN: 'Which network should receive it? FloFi delivers that network’s native coin unless you name another asset.',
      PT: 'Em qual rede você quer receber? A FloFi entrega a moeda nativa dessa rede, a menos que você cite outro ativo.' } };
  }
  const output = symbol ? outputsOf(destination).find(o => o.symbol === symbol)! : outputsOf(destination).find(o => o.kind === 'NATIVE')!;
  const network = nameOf(destination), defaulted = !symbol;
  // A defaulted asset is not stored in the open request: the answer re-derives it (and its note).
  const asked = { networks: [destination], destination, ...defaulted ? {} : { symbol: output.symbol }, ...keep };
  if (!reading.amount) return { kind: 'ASK', open: { field: 'amount', ...asked },
    options: [], text: {
      EN: `How much bitcoin should FloFi convert to ${output.symbol} on ${network}? Write an amount in BTC or sats, a percentage, half or max.`,
      PT: `Quanto bitcoin a FloFi deve converter em ${output.symbol} na rede ${network}? Informe um valor em BTC ou sats, uma porcentagem, metade ou máximo.` } };
  const ecosystem = bitcoinOriginDestinationEcosystem(destination), wallet = ecosystem === 'SOLANA' ? 'Solana' : 'EVM';
  let recipient: string, own = false;
  if (reading.recipient) {
    const check = checkDestinationAddress(destination, reading.recipient);
    if (!check.ok) return refuse('BITCOIN_BRIDGE_RECIPIENT_INVALID',
      `${short(reading.recipient)} is not a valid ${network} address. Write a ${network} address, or leave it out to receive in your connected ${wallet} wallet. Nothing was prepared.`,
      `${short(reading.recipient)} não é um endereço válido na rede ${network}. Informe um endereço da rede ${network}, ou deixe-o de fora para receber na sua carteira ${wallet} conectada. Nada foi preparado.`);
    recipient = check.address;
  } else {
    if (reading.askRecipient) return { kind: 'ASK', open: { field: 'recipient', ...asked }, options: [], text: {
      EN: `Which ${network} address receives the ${output.symbol}? Write the address.`, PT: `Qual endereço da rede ${network} recebe o ${output.symbol}? Informe o endereço.` } };
    const mine = ecosystem === 'SOLANA' ? connected.SOLANA : connected.EVM, check = mine ? checkDestinationAddress(destination, mine) : null;
    if (!check?.ok) return { kind: 'ASK', open: { field: 'recipient', ...asked },
      options: [], text: retry ? {
        EN: `No ${wallet} wallet is connected yet. Connect your ${wallet} wallet, or write the ${network} address that receives the ${output.symbol}. Nothing was prepared.`,
        PT: `Nenhuma carteira ${wallet} está conectada ainda. Conecte a sua carteira ${wallet}, ou informe o endereço da rede ${network} que recebe o ${output.symbol}. Nada foi preparado.` } : {
        EN: `Which ${network} address receives the ${output.symbol}? Connect your ${wallet} wallet and say “done”, or write the address. Nothing was prepared.`,
        PT: `Qual endereço da rede ${network} recebe o ${output.symbol}? Conecte a sua carteira ${wallet} e diga “pronto”, ou informe o endereço. Nada foi preparado.` } };
    recipient = check.address; own = true;
  }
  const amount = amountCopy(reading.amount), notes: Record<BitcoinBridgeChatLanguage, string[]> = { EN: [], PT: [] };
  if (defaulted) {
    const others = outputsOf(destination).filter(o => o.kind !== 'NATIVE').map(o => o.symbol);
    notes.EN.push(`You did not name the asset to receive: FloFi chose ${output.symbol}, the native coin of ${network}.${others.length ? ` To receive ${list(others, 'or')}, ask again naming it.` : ''}`);
    notes.PT.push(`Você não citou o ativo a receber: a FloFi escolheu ${output.symbol}, a moeda nativa da rede ${network}.${others.length ? ` Para receber ${list(others, 'ou')}, peça de novo citando o ativo.` : ''}`);
  }
  const to: Copy = own ? { EN: `your connected ${wallet} wallet ${short(recipient)}`, PT: `sua carteira ${wallet} conectada ${short(recipient)}` } : { EN: short(recipient), PT: short(recipient) };
  const request: BitcoinOriginLockedRequest = { destinationChain: UNIVERSAL_NETWORKS[destination].chain,
    outputAsset: output.kind === 'NATIVE' ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: output.address! }, amount: reading.amount, recipient,
    ...reading.slippageBps !== undefined ? { slippageBps: reading.slippageBps } : {} };
  return { kind: 'CARD', card: { intent: 'BRIDGE', destination, symbol: output.symbol, request }, notes, text: {
    EN: `Here is your conversion from Bitcoin: ${amount.EN} to ${output.symbol} on ${network}, delivered to ${to.EN}. Choose Get quote: FloFi asks Relay for a live route and shows the Review (Bitcoin network fee, Relay’s fees, expected and minimum ${output.symbol}, total debit). You then approve and sign one Bitcoin transaction in UniSat. Nothing is sent before you sign.`,
    PT: `Aqui está a sua conversão a partir do Bitcoin: ${amount.PT} em ${output.symbol} na rede ${network}, entregue em ${to.PT}. Toque em Obter cotação: a FloFi pede à Relay uma rota ao vivo e mostra a Revisão (taxa da rede Bitcoin, taxas da Relay, ${output.symbol} previsto e mínimo, débito total). Depois você aprova e assina uma transação Bitcoin na UniSat. Nada é enviado antes da sua assinatura.` } };
}
