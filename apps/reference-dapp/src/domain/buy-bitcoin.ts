// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: the "Buy Bitcoin" conversation — native BTC on Bitcoin Mainnet, bought with an asset the owner holds on one of FloFi's
 * source networks and delivered to an explicit Bitcoin address.
 *
 * A product journey over the shared infrastructure only: a complete request becomes the ordinary universal bridge command
 * (`bridge <amount> <asset> from <network> to Bitcoin receive BTC to <address> via relay slippage <bps> bps`), so the Canvas card,
 * Simulate → Review → Execute, the FloFi fee, reconciliation and history are the universal router's own. Read deterministically from
 * the owner's words (EN/PT), never from a model: amounts, assets, networks and the address are taken only as written.
 *
 *  - Missing information is asked one field at a time (asset, source network, amount, Bitcoin address); nothing is guessed.
 *  - "my wallet" / "minha carteira" / "para mim" never becomes an address: FloFi connects no Bitcoin wallet, so the owner names the
 *    Bitcoin address (or picks one saved in the account's address book).
 *  - The destination is always native BTC: WBTC, cbBTC, tBTC or any token are never offered as Bitcoin.
 *  - A share of the balance (25%, half, all) is computed from the wallet's balance by the existing amount shortcuts, never here.
 *  - Native SOL → BTC is not offered: Relay answers "route disabled" for it (live, 2026-11-30); USDC/USDT on Solana are.
 */
import { bitcoinAddressRefusal, parseBitcoinAddress, UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { relativeAmountIn, type RelativeAmount } from './relative-amount';
import { resolveUniversalAsset, universalAssetReference, universalChatSentence, type UniversalBridgeInput } from './universal-bridge-authoring';
import { networkIdentity } from './network-registry';
import { DEFAULT_SLIPPAGE } from './slippage-policy';

export type BuyBitcoinLanguage = 'EN' | 'PT';
export type BuyBitcoinAmount = { readonly kind: 'EXACT'; readonly value: string } | { readonly kind: 'USD'; readonly value: string }
  | { readonly kind: 'RELATIVE'; readonly relative: RelativeAmount };
export type BuyBitcoinDraft = { readonly source: UniversalSourceNetworkKey | null; readonly asset: string | null; readonly amount: BuyBitcoinAmount | null;
  readonly recipient: string | null; readonly language: BuyBitcoinLanguage };
export type SavedBitcoinAddress = { readonly label: string; readonly address: string };
export type BuyBitcoinField = 'asset' | 'source' | 'amount' | 'recipient';
export type BuyBitcoinStep =
  | { readonly kind: 'ASK'; readonly field: BuyBitcoinField; readonly draft: BuyBitcoinDraft; readonly text: Readonly<Record<BuyBitcoinLanguage, string>>;
      readonly options: readonly string[] }
  | { readonly kind: 'READY'; readonly draft: BuyBitcoinDraft; readonly input: UniversalBridgeInput; readonly sentence: string;
      readonly notes: Readonly<Record<BuyBitcoinLanguage, readonly string[]>> }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Readonly<Record<BuyBitcoinLanguage, string>> };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const fail = (code: string): never => { throw new Error(code); };
/** The source assets FloFi offers for buying BTC (each resolved on its network's catalog at authoring; Relay verifies the route at Simulate). */
export const BUY_BITCOIN_ASSETS = Object.freeze(['USDC', 'USDT', 'ETH', 'USDG', 'SOL'] as const);
const STABLE = new Set(['USDC', 'USDT', 'USDG']);
const ASSET_WORD = String.raw`(usdc|usdt|usdg|weth|eth|ether|sol|solana)`;
const BTC_WORD = String.raw`(?<![a-z])(?:bitcoin|btc|xbt)(?![a-z])`;
const TOKENIZED_BTC = /(?<![a-z])(?:wbtc|cbbtc|tbtc|lbtc|btcb|solvbtc)(?![a-z])/;
const BUY_VERB = /(?<![a-z])(?:compr\w*|adquir\w*|buy|buying|purchase|get|convert\w*|troc\w*|troqu\w*|swap\w*|exchange|transform\w*|quero|want)(?![a-z])/;
const SELL = /(?<![a-z])(?:vend\w*|sell\w*)(?![a-z])/;
/** BTC is the TARGET: "em/para/por/to/into/for (native) BTC", "buy (some) bitcoin", "worth of bitcoin", "BTC nativo". */
const BTC_TARGET = new RegExp(String.raw`(?:(?:em|para|por|pra|to|into|for|in|de|of)\s+(?:(?:o|um\s+pouco\s+de|some|native|nativo)\s+)*${BTC_WORD}` +
  String.raw`|(?:compr\w*|buy|purchase|get|adquir\w*)\s+(?:(?:some|um\s+pouco\s+de|native|nativo|o|de)\s+)*${BTC_WORD}|worth\s+of\s+(?:native\s+)?${BTC_WORD})`);
/** "buy 0.01 BTC", "compre 0,001 bitcoin": an amount OF BTC to receive. */
const BUY_OUTPUT_AMOUNT = new RegExp(String.raw`(?:compr\w*|buy|purchase|get|adquir\w*)\s+(?:(?:me|some|um\s+pouco\s+de)\s+)?\d+(?:[.,]\d+)?\s*${BTC_WORD}`);
/** BTC as the thing SPENT ("0.1 BTC em USDC", "convert my bitcoin to"): selling BTC is outside this journey. */
const BTC_SOURCE = new RegExp(String.raw`(?:\d\s*${BTC_WORD}\s+(?:em|para|por|to|into|for)\s)|(?:(?:meu|meus|minha|my)\s+${BTC_WORD}\s+(?:em|para|por|to|into|for)\s)`);
const SELF_WORDS = /(?<![a-z])(?:minha\s+carteira|meu\s+endereco|para\s+mim|pra\s+mim|my\s+(?:bitcoin\s+|btc\s+)?wallet|to\s+me|myself|minha\s+carteira\s+(?:btc|bitcoin))(?![a-z])/;
const NETWORK_PATTERN: Readonly<Record<UniversalSourceNetworkKey, RegExp>> = {
  solana: /(?<![a-z])solana(?![a-z])/,
  base: /(?<![a-z])(?:na|no|da|do|on|from|in|em|de)\s+base(?![a-z])|(?<![a-z])base\s+(?:network|mainnet|chain)(?![a-z])|(?<![a-z])rede\s+base(?![a-z])/,
  'arbitrum-one': /(?<![a-z])arbitrum(?:\s+one)?(?![a-z])/,
  ethereum: /(?<![a-z])(?:ethereum|mainnet\s+ethereum|ethereum\s+mainnet)(?![a-z])/,
  robinhood: /(?<![a-z])robinhood(?:\s+chain)?(?![a-z])/,
};
const assetKey = (written: string): string => { const upper = written.toUpperCase(); return upper === 'ETHER' || upper === 'WETH' ? 'ETH' : upper === 'SOLANA' ? 'SOL' : upper; };
/** A written amount as an exact decimal; a thousands-grouped form ("1,000", "1.000") reads differently in EN and PT, so it is asked, never guessed. */
const GROUPED = /^\d{1,3}(?:[.,]\d{3})+$/;
const decimalOf = (text: string) => text.replace(',', '.');
/** The networks where FloFi's catalogs resolve the asset (the options a network question offers). */
export function buyBitcoinNetworksFor(asset: string): UniversalSourceNetworkKey[] {
  return UNIVERSAL_SOURCE_NETWORK_KEYS.filter(key => {
    if (asset === 'SOL') return key === 'solana';
    try { return resolveUniversalAsset(key, asset).symbol.toUpperCase() === asset; } catch { return false; }
  });
}
const languageOf = (raw: string): BuyBitcoinLanguage =>
  /(?<![a-z])(?:compre|comprar|compra|converta|converter|troque|trocar|usando|meus|minha|meu|para|em|envie|quero|nativo|da|do|na|no)(?![a-z])/.test(fold(raw)) ? 'PT' : 'EN';

/** What the owner's words state about a Buy Bitcoin request, or null when they are not one. Refusals (sell, tokenized BTC, a testnet address) throw. */
export function readBuyBitcoin(raw: string): BuyBitcoinDraft | null {
  if (typeof raw !== 'string' || raw.length > 600) return null;
  const text = fold(raw).replace(/\s+/g, ' ').trim();
  if (!new RegExp(BTC_WORD).test(text)) return null;
  // A tokenized bitcoin (WBTC, cbBTC…) is an ordinary token swap, never this journey.
  if (TOKENIZED_BTC.test(text)) return null;
  const target = BTC_TARGET.test(text) && BUY_VERB.test(text);
  if (SELL.test(text) || BTC_SOURCE.test(text) && !target) return fail('BUY_BITCOIN_SELL_UNSUPPORTED');
  // "Buy 0.01 BTC": FloFi spends an exact input and shows the BTC it buys; a BTC quantity is never turned into a guessed input.
  if (BUY_OUTPUT_AMOUNT.test(text)) return fail('BUY_BITCOIN_OUTPUT_AMOUNT');
  if (!target) return null;
  const language = languageOf(raw);
  // Amount: "100 USDC", "0,5 SOL", "$100", "100 dólares", "25% do meu ETH", "metade", "todo o meu USDC".
  const exact = new RegExp(String.raw`(?<![\w.,])(\d+(?:[.,]\d+)?)\s*${ASSET_WORD}(?![a-z])`).exec(text);
  const usd = /(?:\$\s?|us\$\s?)(\d+(?:[.,]\d+)?)(?!\s*%)|(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(?:dolares|dolar|usd|dollars?)(?![a-z])/.exec(text);
  const relative = relativeAmountIn(raw);
  if (/(?<![\w.,])\d+(?:[.,]\d+)?\s*(?:reais|real|brl|r\$)(?![a-z])|r\$\s?\d/.test(text)) return fail('BUY_BITCOIN_FIAT_AMOUNT');
  let amount: BuyBitcoinAmount | null = null, asset: string | null = null;
  if (exact) { amount = GROUPED.test(exact[1]!) ? null : { kind: 'EXACT', value: decimalOf(exact[1]!) }; asset = assetKey(exact[2]!); }
  else if (relative) amount = { kind: 'RELATIVE', relative };
  else if (usd) amount = GROUPED.test(usd[1] ?? usd[2]!) ? null : { kind: 'USD', value: decimalOf(usd[1] ?? usd[2]!) };
  // The asset spent: "(using|with|com|usando|do meu|de|of my) USDC", "meus USDC", "my ETH".
  if (!asset) {
    const named = new RegExp(String.raw`(?<![a-z])(?:using|with|com|usando|from|of|do|da|dos|das|de|meu|meus|minha|minhas|my|o|a|os|as)\s+(?:(?:my|meu|meus|minha|minhas|o|a|os|as)\s+)*${ASSET_WORD}(?![a-z])`).exec(text);
    if (named) asset = assetKey(named[1]!);
  }
  // The source network, when named ("USDC da Base", "on Arbitrum", "Solana"); SOL is on Solana and USDG on Robinhood Chain by definition.
  const networks = UNIVERSAL_SOURCE_NETWORK_KEYS.filter(key => NETWORK_PATTERN[key].test(text));
  let source: UniversalSourceNetworkKey | null = networks.length === 1 ? networks[0]! : null;
  if (!source && asset) { const only = buyBitcoinNetworksFor(asset); if (only.length === 1) source = only[0]!; }
  // An address written in the request; any other address shape is refused (never read as a Bitcoin address).
  const recipient = recipientIn(raw);
  return { source, asset, amount, recipient, language };
}
/** A Bitcoin Mainnet address written in the text (canonical), null when none; a testnet, EVM or Solana address given as the destination throws. */
function recipientIn(raw: string): string | null {
  const words = raw.split(/[\s,;()]+/).map(w => w.replace(/[.!?:]+$/, '')).filter(Boolean);
  // Two different Bitcoin addresses in one message are never resolved by position (a payment cannot be reversed): the owner names one.
  const found = [...new Set(words.map(word => parseBitcoinAddress(word)?.address).filter((a): a is string => !!a))];
  if (found.length > 1) fail('BITCOIN_ADDRESS_AMBIGUOUS');
  if (found.length === 1) return found[0]!;
  for (const word of words) {
    const refusal = bitcoinAddressRefusal(word);
    if (refusal === 'BITCOIN_ADDRESS_TESTNET') fail('BITCOIN_ADDRESS_TESTNET');
    if (/^(?:bc1|tb1)[0-9a-z]{6,}$/i.test(word) || /^[13][1-9A-HJ-NP-Za-km-z]{24,34}$/.test(word)) fail('BITCOIN_ADDRESS_INVALID');
    if (/^0x[0-9a-fA-F]{40}$/.test(word)) fail('BITCOIN_ADDRESS_NOT_BITCOIN');
  }
  return null;
}

/** Merges the owner's answer to the open question into the draft. `null`: the answer is not about this request (a new request starts). */
export function answerBuyBitcoin(draft: BuyBitcoinDraft, field: BuyBitcoinField, raw: string, saved: readonly SavedBitcoinAddress[] = []): BuyBitcoinDraft | null {
  const text = fold(raw).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (field === 'recipient') {
    const norm = (value: string) => fold(value).replace(/\s+/g, ' ').trim();
    const label = saved.find(s => norm(s.label) === text || norm(savedOption(s)) === text);
    if (label) return { ...draft, recipient: parseBitcoinAddress(label.address)?.address ?? fail('BITCOIN_ADDRESS_INVALID') };
    const written = recipientIn(raw);
    if (written) return { ...draft, recipient: written };
    if (SELF_WORDS.test(text)) return fail('BITCOIN_ADDRESS_REQUIRED');
    const refusal = bitcoinAddressRefusal(raw.trim());
    return refusal && /^\S+$/.test(raw.trim()) ? fail(refusal) : null;
  }
  if (field === 'source') {
    const key = UNIVERSAL_SOURCE_NETWORK_KEYS.find(k => fold(UNIVERSAL_NETWORKS[k].name) === text || NETWORK_PATTERN[k].test(text) || text === k || (k === 'base' && text === 'base'));
    return key ? { ...draft, source: key } : null;
  }
  if (field === 'asset') {
    const match = new RegExp(String.raw`^${ASSET_WORD}$`).exec(text);
    if (!match) return null;
    const asset = assetKey(match[1]!), only = buyBitcoinNetworksFor(asset);
    return { ...draft, asset, source: draft.source && only.includes(draft.source) ? draft.source : only.length === 1 ? only[0]! : null };
  }
  const relative = /^(?:max|maximo|tudo|all)$/.test(text) ? { kind: 'ALL' as const } : relativeAmountIn(raw, draft.asset);
  if (relative) return { ...draft, amount: { kind: 'RELATIVE', relative } };
  const number = /^(\d+(?:[.,]\d+)?)(?:\s*([a-z]+))?$/.exec(text);
  if (!number || number[2] && assetKey(number[2]) !== draft.asset) return null;
  if (GROUPED.test(number[1]!)) return fail('BUY_BITCOIN_AMOUNT_AMBIGUOUS');
  return { ...draft, amount: { kind: 'EXACT', value: decimalOf(number[1]!) } };
}
export const savedOption = (s: SavedBitcoinAddress) => `${s.label} · ${s.address.slice(0, 8)}…${s.address.slice(-6)}`;

const COPY = {
  EN: {
    asset: 'Which asset do you want to use to buy Bitcoin (BTC)?',
    source: (asset: string) => `On which network is the ${asset} you want to use?`,
    amount: (asset: string, network: string) => `How much ${asset} on ${network} do you want to convert to Bitcoin (BTC)?`,
    usdNotStable: (asset: string, value: string) => `How much ${asset} should I use? FloFi does not convert US$${value} into ${asset} without a price you approve; name the ${asset} amount.`,
    recipient: 'Which Bitcoin address should receive the BTC? Paste a Bitcoin Mainnet address (bc1…, 1… or 3…). FloFi does not connect Bitcoin wallets, so it never assumes "my wallet".',
    sell: 'FloFi buys native Bitcoin; selling BTC or sending from the Bitcoin network is not available.',
    fiat: 'FloFi buys Bitcoin with crypto you hold (USDC, USDT, ETH…), not with reais. Name the amount in a token, e.g. "Buy Bitcoin with 100 USDC on Base".',
    solNative: 'Native SOL → BTC is not offered by the route provider right now. You can buy BTC with USDC or USDT on Solana.',
    unsupported: (asset: string) => `${asset} cannot be used to buy Bitcoin here. Use USDC, USDT, ETH, USDG or a Solana stablecoin.`,
    testnet: 'That is a Bitcoin testnet address. FloFi delivers BTC only on Bitcoin Mainnet: paste a Mainnet address (bc1…, 1… or 3…).',
    notBitcoin: 'That is not a Bitcoin address (EVM and Solana addresses cannot receive BTC). Paste a Bitcoin Mainnet address (bc1…, 1… or 3…).',
    invalid: 'That Bitcoin address is not valid (check every character). Paste a Bitcoin Mainnet address (bc1…, 1… or 3…).',
    required: 'FloFi does not know a Bitcoin address of yours. Paste the Bitcoin Mainnet address that should receive the BTC.',
    ambiguousAddress: 'Your message has more than one Bitcoin address. Send only the one that should receive the BTC.',
    outputAmount: 'FloFi buys Bitcoin by the amount you spend. Say how much to use, e.g. "Buy Bitcoin with 100 USDC on Base"; the estimated BTC is shown at Review.',
    ambiguousAmount: 'Write the amount without thousands separators (e.g. 1000 or 1000.50), so it cannot be misread.',
    noteUsd: (value: string, asset: string) => `US$${value} is read as ${value} ${asset} (a dollar stablecoin; its price can differ slightly from US$1).`,
    noteNative: 'You receive native BTC on the Bitcoin network — never a token such as WBTC or cbBTC.',
    noteAddress: (address: string) => `Delivered to the Bitcoin address ${address}. Check it: a Bitcoin payment cannot be reversed.`,
    noteReview: 'The estimated BTC, the minimum received, fees and the quote expiry are shown at Review, from a live quote.',
  },
  PT: {
    asset: 'Qual ativo você quer usar para comprar Bitcoin (BTC)?',
    source: (asset: string) => `Em qual rede está o ${asset} que você quer usar?`,
    amount: (asset: string, network: string) => `Quanto ${asset} na ${network} você quer converter em Bitcoin (BTC)?`,
    usdNotStable: (asset: string, value: string) => `Quanto ${asset} devo usar? A FloFi não converte US$${value} em ${asset} sem um preço aprovado por você; informe o valor em ${asset}.`,
    recipient: 'Qual endereço Bitcoin deve receber o BTC? Cole um endereço da Bitcoin Mainnet (bc1…, 1… ou 3…). A FloFi não conecta carteiras Bitcoin, então nunca assume "minha carteira".',
    sell: 'A FloFi compra Bitcoin nativo; vender BTC ou enviar a partir da rede Bitcoin não está disponível.',
    fiat: 'A FloFi compra Bitcoin com cripto que você tem (USDC, USDT, ETH…), não com reais. Informe o valor em um token, ex.: "Compre Bitcoin com 100 USDC na Base".',
    solNative: 'SOL nativo → BTC não é oferecido pelo provedor de rotas no momento. Você pode comprar BTC com USDC ou USDT na Solana.',
    unsupported: (asset: string) => `${asset} não pode ser usado para comprar Bitcoin aqui. Use USDC, USDT, ETH, USDG ou uma stablecoin na Solana.`,
    testnet: 'Esse é um endereço de testnet do Bitcoin. A FloFi entrega BTC apenas na Bitcoin Mainnet: cole um endereço Mainnet (bc1…, 1… ou 3…).',
    notBitcoin: 'Esse não é um endereço Bitcoin (endereços EVM e Solana não recebem BTC). Cole um endereço da Bitcoin Mainnet (bc1…, 1… ou 3…).',
    invalid: 'Esse endereço Bitcoin não é válido (confira cada caractere). Cole um endereço da Bitcoin Mainnet (bc1…, 1… ou 3…).',
    required: 'A FloFi não conhece um endereço Bitcoin seu. Cole o endereço da Bitcoin Mainnet que deve receber o BTC.',
    ambiguousAddress: 'Sua mensagem tem mais de um endereço Bitcoin. Envie somente o que deve receber o BTC.',
    outputAmount: 'A FloFi compra Bitcoin pelo valor que você gasta. Diga quanto usar, ex.: "Compre Bitcoin com 100 USDC na Base"; o BTC estimado aparece na revisão.',
    ambiguousAmount: 'Escreva o valor sem separador de milhar (ex.: 1000 ou 1000,50), para que não haja dupla leitura.',
    noteUsd: (value: string, asset: string) => `US$${value} foi lido como ${value} ${asset} (uma stablecoin de dólar; o preço pode diferir levemente de US$1).`,
    noteNative: 'Você recebe BTC nativo na rede Bitcoin — nunca um token como WBTC ou cbBTC.',
    noteAddress: (address: string) => `Entrega no endereço Bitcoin ${address}. Confira: um pagamento em Bitcoin não pode ser revertido.`,
    noteReview: 'O BTC estimado, o mínimo recebido, as taxas e a validade da cotação aparecem na revisão, a partir de uma cotação real.',
  },
} as const;
const both = (pick: (c: (typeof COPY)['EN'] | (typeof COPY)['PT']) => string) => ({ EN: pick(COPY.EN), PT: pick(COPY.PT) });
/** The localized refusal of a Buy Bitcoin code (address, sell, fiat, unsupported asset). */
export function buyBitcoinRefusal(code: string, asset?: string): Readonly<Record<BuyBitcoinLanguage, string>> {
  return code === 'BUY_BITCOIN_SELL_UNSUPPORTED' ? both(c => c.sell) : code === 'BUY_BITCOIN_FIAT_AMOUNT' ? both(c => c.fiat)
    : code === 'BUY_BITCOIN_SOL_NATIVE_UNAVAILABLE' ? both(c => c.solNative) : code === 'BITCOIN_ADDRESS_TESTNET' ? both(c => c.testnet)
      : code === 'BITCOIN_ADDRESS_NOT_BITCOIN' ? both(c => c.notBitcoin) : code === 'BITCOIN_ADDRESS_REQUIRED' ? both(c => c.required)
        : code === 'BITCOIN_ADDRESS_AMBIGUOUS' ? both(c => c.ambiguousAddress) : code === 'BUY_BITCOIN_OUTPUT_AMOUNT' ? both(c => c.outputAmount) : code === 'BUY_BITCOIN_AMOUNT_AMBIGUOUS' ? both(c => c.ambiguousAmount)
        : code === 'BUY_BITCOIN_ASSET_UNSUPPORTED' ? both(c => c.unsupported(asset ?? 'This asset')) : both(c => c.invalid);
}
/** The next step of a draft: the one question still open, the refusal, or the exact universal bridge command. */
export function nextBuyBitcoinStep(draft: BuyBitcoinDraft, saved: readonly SavedBitcoinAddress[] = []): BuyBitcoinStep {
  const ask = (field: BuyBitcoinField, text: Readonly<Record<BuyBitcoinLanguage, string>>, options: readonly string[] = []): BuyBitcoinStep =>
    ({ kind: 'ASK', field, draft, text, options });
  if (!draft.asset) return ask('asset', both(c => c.asset), ['USDC', 'ETH', 'USDT']);
  if (!(BUY_BITCOIN_ASSETS as readonly string[]).includes(draft.asset)) return { kind: 'REFUSED', code: 'BUY_BITCOIN_ASSET_UNSUPPORTED', text: buyBitcoinRefusal('BUY_BITCOIN_ASSET_UNSUPPORTED', draft.asset) };
  if (draft.asset === 'SOL') return { kind: 'REFUSED', code: 'BUY_BITCOIN_SOL_NATIVE_UNAVAILABLE', text: buyBitcoinRefusal('BUY_BITCOIN_SOL_NATIVE_UNAVAILABLE') };
  const offered = buyBitcoinNetworksFor(draft.asset);
  if (!draft.source || !offered.includes(draft.source)) return ask('source', both(c => c.source(draft.asset!)), offered.map(k => UNIVERSAL_NETWORKS[k].name));
  const network = UNIVERSAL_NETWORKS[draft.source].name, asset = draft.asset;
  if (!draft.amount || draft.amount.kind === 'RELATIVE') return ask('amount', both(c => c.amount(asset, network)));
  if (draft.amount.kind === 'USD' && !STABLE.has(asset)) return ask('amount', { EN: COPY.EN.usdNotStable(asset, draft.amount.value), PT: COPY.PT.usdNotStable(asset, draft.amount.value) });
  if (!draft.recipient) return ask('recipient', both(c => c.recipient), saved.filter(s => parseBitcoinAddress(s.address)).map(savedOption));
  const value = draft.amount.value;
  const input: UniversalBridgeInput = { source: draft.source, destination: 'bitcoin', inputAsset: universalAssetReference(draft.source, asset), outputAsset: 'BTC', amount: value,
    recipient: draft.recipient, slippage: DEFAULT_SLIPPAGE, routing: 'RELAY' };
  const notes = (c: (typeof COPY)['EN'] | (typeof COPY)['PT']) => [...draft.amount!.kind === 'USD' ? [c.noteUsd(value, asset)] : [], c.noteNative, c.noteAddress(draft.recipient!), c.noteReview];
  return { kind: 'READY', draft, input, sentence: universalChatSentence(input), notes: { EN: notes(COPY.EN), PT: notes(COPY.PT) } };
}
/** The copilot network id of a source network (what the existing balance shortcuts read). */
export const buyBitcoinCopilotNetwork = (key: UniversalSourceNetworkKey) => networkIdentity(UNIVERSAL_NETWORKS[key].chain)?.copilot ?? null;
