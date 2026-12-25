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
 *  - A connected or saved Bitcoin wallet is offered only for explicit selection by the owner.
 *  - The destination is always native BTC: WBTC, cbBTC, tBTC or any token are never offered as Bitcoin.
 *  - A share of the balance (25%, half, all) is computed from the wallet's balance by the existing amount shortcuts, never here.
 *  - Availability is never hard-coded: native SOL → BTC (Relay answered "route disabled" on 2026-11-30) is authored like any other source and the
 *    live quote at Review decides; FloFi says so when no verified route is offered.
 */
import { bitcoinAddressRefusal, parseBitcoinAddress, UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { withoutIdentifiers } from './copilot-asset-intent';
import { relativeAnswerIn, relativeAmountIn, type RelativeAmount } from './relative-amount';
import { resolveUniversalAsset, universalAssetReference, universalChatSentence, type UniversalBridgeInput } from './universal-bridge-authoring';
import { catalogNetworksNamed, networkIdentity } from './network-registry';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';
import { DEFAULT_SLIPPAGE } from './slippage-policy';

export type BuyBitcoinLanguage = 'EN' | 'PT';
export type BuyBitcoinAmount = { readonly kind: 'EXACT'; readonly value: string } | { readonly kind: 'USD'; readonly value: string }
  | { readonly kind: 'RELATIVE'; readonly relative: RelativeAmount };
export type BuyBitcoinDraft = { readonly source: UniversalSourceNetworkKey | null; readonly asset: string | null; readonly amount: BuyBitcoinAmount | null;
  readonly recipient: string | null; readonly language: BuyBitcoinLanguage };
/** BUILD-BITCOIN-WALLET-005: the connected Bitcoin wallet by its own name; one linked from another browser is only known to be a Bitcoin wallet. */
export const connectedBitcoinLabel = (wallet: string | null | undefined): string => ({ UNISAT: 'UniSat', XVERSE: 'Xverse', LEATHER: 'Leather' } as Readonly<Record<string, string>>)[wallet ?? ''] ?? 'Bitcoin';
/** BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): `receiveOnly` marks a wallet FloFi cannot spend from yet (its own embedded one, unless a connected wallet holds the key). */
export type SavedBitcoinAddress = { readonly label: string; readonly address: string; readonly receiveOnly?: boolean };
export type BuyBitcoinField = 'asset' | 'source' | 'amount' | 'recipient';
export type BuyBitcoinStep =
  | { readonly kind: 'ASK'; readonly field: BuyBitcoinField; readonly draft: BuyBitcoinDraft; readonly text: Readonly<Record<BuyBitcoinLanguage, string>>;
      readonly options: readonly string[] }
  | { readonly kind: 'READY'; readonly draft: BuyBitcoinDraft; readonly input: UniversalBridgeInput; readonly sentence: string;
      readonly notes: Readonly<Record<BuyBitcoinLanguage, readonly string[]>> }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Readonly<Record<BuyBitcoinLanguage, string>> };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const fail = (code: string): never => { throw new Error(code); };
/** The source assets FloFi offers for buying BTC (each resolved on its network's catalog at authoring; Relay verifies the route live at Review). */
export const BUY_BITCOIN_ASSETS = Object.freeze(['USDC', 'USDT', 'USDG', 'ETH', 'WETH', 'SOL'] as const);
const STABLE = new Set(['USDC', 'USDT', 'USDG']);
/** Asset words (never the network word "Solana": "USDC na Solana" spends USDC). */
const ASSET_WORD = String.raw`(usdc|usdt|usdg|weth|eth|ether|sol)`;
const BTC = String.raw`(?:bitcoin|btc|xbt)(?![a-z])`;
const BTC_WORD = String.raw`(?<![a-z])` + BTC;
const TOKENIZED_BTC = /(?<![a-z])(?:wbtc|cbbtc|tbtc|lbtc|btcb|solvbtc)(?![a-z])/;
const WORDS = String.raw`(?:\S+\s+){0,8}?`;
const LEAD = String.raw`(?:(?:o|um|uma|some|native|nativo|bitcoin)\s+)?`;
/** "buy/compre … bitcoin": the buy verb governs the BTC it names, within one clause. */
const BUY_TARGET = new RegExp(String.raw`(?<![a-z])(?:compr\w*|adquir\w*|buy|buying|purchase)\s+${WORDS}${LEAD}${BTC_WORD}`);
/** "convert/troque/swap/sell … into/em/por BTC": BTC is what the conversion produces. */
const CONVERT_TARGET = new RegExp(String.raw`(?<![a-z])(?:convert\w*|convers\w*|troc\w*|troqu\w*|swap\w*|exchange\w*|transform\w*|mud\w*|sell\w*|vend\w*)\s+${WORDS}` +
  String.raw`(?:em|para|por|pra|to|into|for|in)\s+${LEAD}${BTC_WORD}`);
/** BTC as the thing SOLD: "sell (my|0.1) BTC", "converta 0,1 BTC em USDC". Selling BTC is outside this journey. */
const SELL_BTC = new RegExp(String.raw`(?<![a-z])(?:vend\w*|sell\w*|convert\w*|troc\w*|troqu\w*|swap\w*|exchange\w*)\s+(?:(?:all|todo|toda|todos|meu|meus|minha|minhas|my|o|a|um|uma|some|\d+(?:[.,]\d+)?)\s+)*${BTC_WORD}`);
/** "buy 0.01 BTC", "compre 0,001 bitcoin": an amount OF BTC to receive. */
const BUY_OUTPUT_AMOUNT = new RegExp(String.raw`(?<![a-z])(?:compr\w*|buy|purchase|adquir\w*)\s+(?:(?:me|some|um\s+pouco\s+de)\s+)?\d+(?:[.,]\d+)?\s*${BTC_WORD}`);
/** Questions about Bitcoin (price, alerts, charts) are never a purchase. */
const INFORMATIONAL = /(?<![a-z])(?:price|prices|preco|precos|cotacao|quanto\s+(?:vale|custa|esta)|how\s+much\s+(?:is|does)|alert\w*|alerta\w*|notif\w*|avis\w*|grafico|chart\w*|news|noticia\w*)(?![a-z])/;
/** A schedule or a condition is an automation (the Copilot's automation path), never a one-time purchase that silently drops it. */
const RECURRING = new RegExp(String.raw`(?<![a-z])(?:every(?:day)?|each|weekly|daily|nightly|hourly|monthly|bi-?weekly|fortnight\w*|quinzena\w*|fi(?:m|ns)\s+de\s+semana|weekends?|dia\s+sim|toda\s+hora|de\s+hora\s+em\s+hora|\d+\s+em\s+\d+|tod[oa]s?\s+(?:[oa]s?\s+)?(?:dias?|semanas?|mes(?:es)?|manhas?|tardes?|noites?|vez(?:es)?|segundas?|tercas?|quartas?|quintas?|sextas?|sabados?|domingos?)|` +
  String.raw`(?:aos|as|nas|nos)\s+(?:segundas|tercas|quartas|quintas|sextas|sabados|domingos)|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days|segunda\s+a\s+(?:sexta|sabado|domingo)|cada|semanal\w*|diari\w*|mensal\w*|when|whenever|quando|if|below|abaixo|above|acima|dca|recorr\w*|recurr\w*|schedul\w*|agend\w*|caso)(?![a-z])` +
  // "100 USDC a week", "bitcoin por dia", "1x por semana": how often, right after what is bought or spent. "Hold for a month" says how long.
  String.raw`|(?:\d\s*x?|(?<![a-z])(?:usd[a-z]?|dolar(?:es)?|dollars?|reais|w?eth|sol|bitcoin|btc|sats?|vez(?:es)?|times?|once|twice|uma?|one))\s+(?:por|per|a|ao)\s+(?:dia|semana|mes|day|week|month)(?![a-z])`);
const SELF_WORDS = /(?<![a-z])(?:minha\s+carteira|meu\s+endereco|para\s+mim|pra\s+mim|my\s+(?:bitcoin\s+|btc\s+)?wallet|to\s+me|myself)(?![a-z])/;
const CANCEL = /^(?:cancel|cancela|cancelar|cancele|stop|parar|pare|esquece|esqueca|deixa|nevermind|never\s+mind|nao|no)$/;
/** An action verb of another FloFi request: such a message is a new request, never an answer to the open Buy Bitcoin question. */
const OTHER_REQUEST = /(?<![a-z])(?:swap|bridge|send|transfer|pay|supply|borrow|repay|withdraw|deposit|stake|lend|troque|trocar|envie|enviar|manda|mande|transfira|pague|empreste|saque|deposite|ponte)(?![a-z])/;
const NETWORK_PATTERN: Readonly<Record<UniversalSourceNetworkKey, RegExp>> = {
  solana: /(?<![a-z])solana(?![a-z])/,
  base: /(?<![a-z])(?:na|no|da|do|on|from|in|em|de)\s+base(?![a-z])|(?<![a-z])base\s+(?:network|mainnet|chain|usdc|usdt|eth|weth)(?![a-z])|(?<![a-z])rede\s+base(?![a-z])/,
  'arbitrum-one': /(?<![a-z])arbitrum(?:\s+one)?(?![a-z])/,
  ethereum: /(?<![a-z])(?:ethereum|mainnet\s+ethereum|ethereum\s+mainnet)(?![a-z])/,
  robinhood: /(?<![a-z])robinhood(?:\s+chain)?(?![a-z])/,
};
const assetKey = (written: string): string => { const upper = written.toUpperCase(); return upper === 'ETHER' ? 'ETH' : upper; };
/** A thousands-grouped amount ("1,000", "1.000") reads differently in EN and PT, so it is asked, never guessed ("0.125" is a decimal). */
const GROUPED = /^[1-9]\d{0,2}(?:[.,]\d{3})+$/;
const decimalOf = (text: string) => text.replace(',', '.');
/** The networks where FloFi's catalogs resolve the asset (the options a network question offers). */
export function buyBitcoinNetworksFor(asset: string): UniversalSourceNetworkKey[] {
  return UNIVERSAL_SOURCE_NETWORK_KEYS.filter(key => {
    if (asset === 'SOL') return key === 'solana';
    try { return resolveUniversalAsset(key, asset).symbol.toUpperCase() === asset; } catch { return false; }
  });
}
const languageOf = (raw: string): BuyBitcoinLanguage =>
  /(?<![a-z])(?:compre|comprar|compra|converta|converter|troque|trocar|usando|meus|minha|meu|para|em|envie|quero|nativo|da|do|na)(?![a-z])/.test(fold(raw)) ? 'PT' : 'EN';
/** The one asset a message spends: the amount's asset, else the single asset it names (two different assets are asked, not guessed). */
function assetIn(text: string, exact: RegExpExecArray | null): string | null {
  if (exact) return assetKey(exact[2]!);
  const named = [...new Set([...text.matchAll(new RegExp(String.raw`(?<![a-z])${ASSET_WORD}(?![a-z])`, 'g'))].map(m => assetKey(m[1]!)))];
  return named.length === 1 ? named[0]! : null;
}

/**
 * What the owner's words state about a Buy Bitcoin request, or null when they are not one (a question about Bitcoin, an alert, a schedule or a
 * condition, a tokenized bitcoin, another request). Refusals of a recognised request (selling BTC, a BTC quantity, reais, an invalid or ambiguous
 * address) throw their code.
 */
export function readBuyBitcoin(raw: string): BuyBitcoinDraft | null {
  if (typeof raw !== 'string' || raw.length > 600) return null;
  const text = fold(withoutIdentifiers(raw)).replace(/\s+/g, ' ').trim();
  if (!new RegExp(BTC_WORD).test(text) || TOKENIZED_BTC.test(text) || INFORMATIONAL.test(text) || RECURRING.test(text)) return null;
  const target = BUY_TARGET.test(text) || CONVERT_TARGET.test(text);
  if (SELL_BTC.test(text) && !target) return fail('BUY_BITCOIN_SELL_UNSUPPORTED');
  if (!target) return null;
  // "Buy 0.01 BTC": FloFi spends an exact input and shows the BTC it buys; a BTC quantity is never turned into a guessed input.
  if (BUY_OUTPUT_AMOUNT.test(text)) return fail('BUY_BITCOIN_OUTPUT_AMOUNT');
  if (/(?<![\w.,])\d+(?:[.,]\d+)?\s*(?:reais|real|brl)(?![a-z])|r\$\s?\d/.test(text)) return fail('BUY_BITCOIN_FIAT_AMOUNT');
  const language = languageOf(raw);
  // Amount: "100 USDC", "0,5 SOL", "$100", "100 dólares", "25% do meu ETH", "metade", "todo o meu USDC".
  const exact = new RegExp(String.raw`(?<![\w.,])(\d+(?:[.,]\d+)?)\s*${ASSET_WORD}(?![a-z])`).exec(text);
  const usd = /(?:\$\s?|us\$\s?)(\d+(?:[.,]\d+)?)(?!\s*%)|(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(?:dolares|dolar|usd|dollars?)(?![a-z])/.exec(text);
  const relative = relativeAmountIn(raw);
  let amount: BuyBitcoinAmount | null = null;
  if (exact) amount = GROUPED.test(exact[1]!) ? null : { kind: 'EXACT', value: decimalOf(exact[1]!) };
  else if (relative) amount = { kind: 'RELATIVE', relative };
  else if (usd) amount = GROUPED.test(usd[1] ?? usd[2]!) ? null : { kind: 'USD', value: decimalOf(usd[1] ?? usd[2]!) };
  const asset = assetIn(text, exact);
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
/** The decimals of the draft's asset on its source network (null when either is not known yet). */
function decimalsOf(draft: Pick<BuyBitcoinDraft, 'source' | 'asset'>): number | null {
  if (!draft.source || !draft.asset) return null;
  try { return resolveUniversalAsset(draft.source, universalAssetReference(draft.source, draft.asset)).asset.decimals; } catch { return null; }
}
/** An exact amount the asset can carry: positive, no more decimals than the asset has (throws BUY_BITCOIN_AMOUNT_INVALID). */
function checkedAmount(value: string, decimals: number | null): string {
  const [whole = '', fraction = ''] = value.split('.');
  if (value.length > 40 || !/^\d+(?:\.\d+)?$/.test(value) || !/[1-9]/.test(whole + fraction) || decimals !== null && fraction.length > decimals) fail('BUY_BITCOIN_AMOUNT_INVALID');
  return value;
}

/**
 * Merges the owner's answer to the open question into the draft. `null`: the message is not an answer (the open question is dropped and the
 * message is handled as anything else). A recognisable but unusable answer (an asset or network FloFi does not offer here, an invalid amount or
 * address) throws its code and the question stays open.
 */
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
    const key = UNIVERSAL_SOURCE_NETWORK_KEYS.find(k => fold(UNIVERSAL_NETWORKS[k].name) === text || NETWORK_PATTERN[k].test(text) || text === k || text === k.replace('-one', ''));
    if (key) return { ...draft, source: key };
    return /^[a-z][a-z ]{2,24}$/.test(text) && text.split(' ').length <= 2 ? fail('BUY_BITCOIN_NETWORK_UNSUPPORTED') : null;
  }
  if (field === 'asset') {
    const match = new RegExp(String.raw`^${ASSET_WORD}$`).exec(text);
    if (!match) return /^[a-z][a-z0-9.]{1,11}$/.test(text) ? fail('BUY_BITCOIN_ASSET_UNSUPPORTED') : null;
    const asset = assetKey(match[1]!), only = buyBitcoinNetworksFor(asset);
    return { ...draft, asset, source: draft.source && only.includes(draft.source) ? draft.source : only.length === 1 ? only[0]! : null };
  }
  const relative = relativeAnswerIn(raw, draft.asset ?? '') ?? relativeAmountIn(raw, draft.asset);
  if (relative) return { ...draft, amount: { kind: 'RELATIVE', relative } };
  const usd = /^(?:\$|us\$)\s?(\d+(?:[.,]\d+)?)$|^(\d+(?:[.,]\d+)?)\s*(?:dolares|dolar|usd|dollars?)$/.exec(text);
  if (usd) {
    const written = usd[1] ?? usd[2]!;
    if (GROUPED.test(written)) fail('BUY_BITCOIN_AMOUNT_AMBIGUOUS');
    return { ...draft, amount: { kind: 'USD', value: checkedAmount(decimalOf(written), null) } };
  }
  const number = /^(\d+(?:[.,]\d+)?)(?:\s*([a-z]+))?$/.exec(text);
  if (!number) return null;
  if (number[2] && assetKey(number[2]) !== draft.asset) return fail('BUY_BITCOIN_AMOUNT_INVALID');
  if (GROUPED.test(number[1]!)) return fail('BUY_BITCOIN_AMOUNT_AMBIGUOUS');
  return { ...draft, amount: { kind: 'EXACT', value: checkedAmount(decimalOf(number[1]!), decimalsOf(draft)) } };
}

/** An open Buy Bitcoin question: the draft, the one field asked, and when it was asked (it lapses after `BUY_BITCOIN_QUESTION_TTL_MS`). */
export type BuyBitcoinOpen = { readonly draft: BuyBitcoinDraft; readonly field: BuyBitcoinField; readonly openedAt: number };
export const BUY_BITCOIN_QUESTION_TTL_MS = 15 * 60_000;
export type BuyBitcoinTurn =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'CANCELLED'; readonly text: Readonly<Record<BuyBitcoinLanguage, string>> }
  | { readonly kind: 'REFUSED'; readonly code: string; readonly text: Readonly<Record<BuyBitcoinLanguage, string>>; readonly open: BuyBitcoinOpen | null }
  | { readonly kind: 'ASK'; readonly open: BuyBitcoinOpen; readonly text: Readonly<Record<BuyBitcoinLanguage, string>>; readonly options: readonly string[] }
  | { readonly kind: 'READY'; readonly draft: BuyBitcoinDraft; readonly input: UniversalBridgeInput; readonly sentence: string;
      readonly notes: Readonly<Record<BuyBitcoinLanguage, readonly string[]>> };
/** A short reply that can answer the open question (never a request of its own: those carry an action verb or many words). */
const fragment = (text: string) => text.split(' ').length <= 6 && !OTHER_REQUEST.test(text);
const RETRYABLE = new Set(['BITCOIN_ADDRESS_TESTNET', 'BITCOIN_ADDRESS_NOT_BITCOIN', 'BITCOIN_ADDRESS_INVALID', 'BITCOIN_ADDRESS_REQUIRED', 'BITCOIN_ADDRESS_AMBIGUOUS',
  'BUY_BITCOIN_AMOUNT_AMBIGUOUS', 'BUY_BITCOIN_AMOUNT_INVALID', 'BUY_BITCOIN_NETWORK_UNSUPPORTED', 'BUY_BITCOIN_ASSET_UNSUPPORTED']);
/**
 * One Buy Bitcoin turn, shared by FloFi's chat and the channels. A new Buy Bitcoin request always replaces an open question; a short reply
 * answers it; anything else (another request, an exact command — `exactCommand` — or a lapsed question) leaves the message to the rest of the
 * conversation and drops the open question. Deterministic: nothing here reaches a model.
 */
export function buyBitcoinTurn(raw: string, openInput: BuyBitcoinOpen | null, nowMs: number, options: { readonly exactCommand?: boolean;
  readonly saved?: readonly SavedBitcoinAddress[] } = {}): BuyBitcoinTurn {
  const saved = options.saved ?? [], text = fold(raw).replace(/\s+/g, ' ').trim();
  const open = openInput && nowMs - openInput.openedAt <= BUY_BITCOIN_QUESTION_TTL_MS && nowMs >= openInput.openedAt ? openInput : null;
  const step = (draft: BuyBitcoinDraft) => stepTurn(draft, saved, nowMs);
  if (options.exactCommand) return { kind: 'NONE' };
  // A saved address picked at the open address question (its option button or its exact name) is resolved first, whatever its length or words:
  // FloFi's own option text never falls through to another reading (or to a model).
  if (open?.field === 'recipient') {
    const norm = (value: string) => fold(value).replace(/\s+/g, ' ').trim();
    const picked = saved.find(s => norm(s.label) === text || norm(savedOption(s)) === text);
    if (picked) {
      const address = parseBitcoinAddress(picked.address)?.address;
      if (address) return step({ ...open.draft, recipient: address });
    }
  }
  try {
    const fresh = readBuyBitcoin(raw);
    if (fresh) return step(fresh);
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : 'BITCOIN_ADDRESS_INVALID';
    return { kind: 'REFUSED', code, text: buyBitcoinRefusal(code), open: null };
  }
  if (!open || /\b(?:comprar|compre|compra|adquirir|buy|buying|purchase)\b/.test(text) || !fragment(text)) return { kind: 'NONE' };
  if (CANCEL.test(text)) return { kind: 'CANCELLED', text: both(c => c.cancelled) };
  try {
    const answered = answerBuyBitcoin(open.draft, open.field, raw, saved);
    return answered ? step(answered) : { kind: 'NONE' };
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : 'BUY_BITCOIN_AMOUNT_INVALID';
    const asset = open.draft.asset ?? undefined, decimals = decimalsOf(open.draft);
    const textOf = code === 'BUY_BITCOIN_NETWORK_UNSUPPORTED' ? both(c => c.networkUnsupported(buyBitcoinNetworksFor(open.draft.asset ?? 'USDC').map(k => UNIVERSAL_NETWORKS[k].name).join(', ')))
      : code === 'BUY_BITCOIN_AMOUNT_INVALID' ? both(c => c.amountInvalid(asset ?? '', decimals)) : buyBitcoinRefusal(code, code === 'BUY_BITCOIN_ASSET_UNSUPPORTED' ? raw.trim().toUpperCase() : asset);
    return { kind: 'REFUSED', code, text: textOf, open: RETRYABLE.has(code) ? { ...open, openedAt: nowMs } : null };
  }
}
/** The turn of a draft: its next question, its refusal or its command. */
function stepTurn(draft: BuyBitcoinDraft, saved: readonly SavedBitcoinAddress[], nowMs: number): BuyBitcoinTurn {
  const next = nextBuyBitcoinStep(draft, saved);
  if (next.kind === 'ASK') return { kind: 'ASK', open: { draft: next.draft, field: next.field, openedAt: nowMs }, text: next.text, options: next.options };
  return next.kind === 'REFUSED' ? { kind: 'REFUSED', code: next.code, text: next.text, open: null } : next;
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a purchase already understood (`domain/guided-flows.ts`: closed values a model typed), so no words are read here. What
 * the person did not settle is null and asked one field at a time, as always. `refused`: why the address they gave is not taken (its question stays open).
 */
export function buyBitcoinTurnOf(typed: BuyBitcoinDraft, nowMs: number, options: { readonly saved?: readonly SavedBitcoinAddress[]; readonly refused?: string } = {}): BuyBitcoinTurn {
  // An asset on one network only names it (SOL, USDG), as in the sentence reader.
  const asset = typed.asset === null ? null : assetKey(typed.asset), only = asset && !typed.source ? buyBitcoinNetworksFor(asset) : [];
  const draft: BuyBitcoinDraft = { ...typed, asset, source: typed.source ?? (only.length === 1 ? only[0]! : null) };
  return options.refused ? { kind: 'REFUSED', code: options.refused, text: buyBitcoinRefusal(options.refused), open: { draft: { ...draft, recipient: null }, field: 'recipient', openedAt: nowMs } }
    : stepTurn(draft, options.saved ?? [], nowMs);
}
export const savedOption = (s: SavedBitcoinAddress) => `${s.label} · ${s.address.slice(0, 8)}…${s.address.slice(-6)}`;

const COPY = {
  EN: {
    asset: 'Which asset do you want to use to buy Bitcoin (BTC)?',
    source: (asset: string) => `On which network is the ${asset} you want to use?`,
    amount: (asset: string, network: string) => `How much ${asset} on ${network} do you want to convert to Bitcoin (BTC)?`,
    usdNotStable: (asset: string, value: string) => `How much ${asset} should I use? FloFi does not convert US$${value} into ${asset} without a price you approve; name the ${asset} amount.`,
    recipient: 'Which Bitcoin address should receive the BTC? Paste a Bitcoin Mainnet address (bc1…, 1… or 3…). Use the receiving address from your wallet.',
    sell: 'Here you buy native BTC with crypto you hold; selling BTC or sending from the Bitcoin network is not available.',
    fiat: 'You buy Bitcoin with crypto you hold (USDC, USDT, ETH…), not with reais. Name the amount in a token, e.g. "Buy Bitcoin with 100 USDC on Base".',
    unsupported: (asset: string) => `${asset} cannot be used to buy Bitcoin here. Use USDC, USDT, USDG, ETH, WETH or SOL.`,
    networkUnsupported: (options: string) => `That network is not available for buying Bitcoin with this asset. Choose one of: ${options}.`,
    amountInvalid: (asset: string, decimals: number | null) => `That amount is not valid${asset ? ` for ${asset}` : ''}: use a positive number${decimals === null ? '' : ` with at most ${decimals} decimals`}.`,
    cancelled: 'OK, the Bitcoin purchase was cancelled. Nothing was signed or sent.',
    noteSol: 'Native SOL → BTC depends on the route provider: FloFi checks it live at Review and tells you if no verified route is offered (USDC or USDT on Solana are alternatives).',
    testnet: 'That is a Bitcoin testnet address. FloFi delivers BTC only on Bitcoin Mainnet: paste a Mainnet address (bc1…, 1… or 3…).',
    notBitcoin: 'That is not a Bitcoin address (EVM and Solana addresses cannot receive BTC). Paste a Bitcoin Mainnet address (bc1…, 1… or 3…).',
    invalid: 'That Bitcoin address is not valid (check every character). Paste a Bitcoin Mainnet address (bc1…, 1… or 3…).',
    required: 'FloFi does not know a Bitcoin address of yours. Paste the Bitcoin Mainnet address that should receive the BTC.',
    ambiguousAddress: 'Your message has more than one Bitcoin address. Send only the one that should receive the BTC.',
    outputAmount: 'A Bitcoin purchase is set by the amount you spend. Say how much to use, e.g. "Buy Bitcoin with 100 USDC on Base"; the estimated BTC is shown at Review.',
    ambiguousAmount: 'Write the amount without thousands separators (e.g. 1000 or 1000.50), so it cannot be misread.',
    noteUsd: (value: string, asset: string) => `US$${value} is read as ${value} ${asset} (a dollar stablecoin; its price can differ slightly from US$1).`,
    noteNative: 'You receive native BTC on the Bitcoin network — never a token such as WBTC or cbBTC. Your wallet signs; the route provider sends the BTC directly to the address, and the purchase completes after 6 Bitcoin network confirmations.',
    noteAddress: (address: string) => `BTC will be sent to the Bitcoin address ${address}. Check it: a Bitcoin payment cannot be reversed.`,
    noteReceiveOnly: 'FloFi cannot send or bridge from this Bitcoin wallet yet: to spend, export its key or connect UniSat, Xverse or Leather.',
    relativeUnavailable: 'A share of your balance cannot be computed in this chat (no wallet is connected here). Send the exact amount, e.g. 100.',
    noteReview: 'The estimated BTC, the minimum received, fees and the quote expiry are shown at Review, from a live quote.',
  },
  PT: {
    asset: 'Qual ativo você quer usar para comprar Bitcoin (BTC)?',
    source: (asset: string) => `Em qual rede está o ${asset} que você quer usar?`,
    amount: (asset: string, network: string) => `Quanto ${asset} na ${network} você quer converter em Bitcoin (BTC)?`,
    usdNotStable: (asset: string, value: string) => `Quanto ${asset} devo usar? A FloFi não converte US$${value} em ${asset} sem um preço aprovado por você; informe o valor em ${asset}.`,
    recipient: 'Qual endereço Bitcoin deve receber o BTC? Cole um endereço da rede Bitcoin principal (bc1…, 1… ou 3…). Use o endereço de recebimento da sua carteira.',
    sell: 'Aqui você compra BTC nativo com cripto que você tem; vender BTC ou enviar a partir da rede Bitcoin não está disponível.',
    fiat: 'Você compra Bitcoin com cripto que você tem (USDC, USDT, ETH…), não com reais. Informe o valor em um token, ex.: "Compre Bitcoin com 100 USDC na Base".',
    unsupported: (asset: string) => `${asset} não pode ser usado para comprar Bitcoin aqui. Use USDC, USDT, USDG, ETH, WETH ou SOL.`,
    networkUnsupported: (options: string) => `Essa rede não está disponível para comprar Bitcoin com esse ativo. Escolha uma destas: ${options}.`,
    amountInvalid: (asset: string, decimals: number | null) => `Esse valor não é válido${asset ? ` para ${asset}` : ''}: use um número positivo${decimals === null ? '' : ` com no máximo ${decimals} casas decimais`}.`,
    cancelled: 'Certo, a compra de Bitcoin foi cancelada. Nada foi assinado nem enviado.',
    noteSol: 'SOL nativo → BTC depende do provedor de rotas: a FloFi verifica ao vivo na Revisão e avisa se nenhuma rota verificada for oferecida (USDC ou USDT na Solana são alternativas).',
    testnet: 'Esse é um endereço de testnet do Bitcoin. A FloFi entrega BTC apenas na rede Bitcoin principal: cole um endereço da rede principal (bc1…, 1… ou 3…).',
    notBitcoin: 'Esse não é um endereço Bitcoin (endereços EVM e Solana não recebem BTC). Cole um endereço da rede Bitcoin principal (bc1…, 1… ou 3…).',
    invalid: 'Esse endereço Bitcoin não é válido (confira cada caractere). Cole um endereço da rede Bitcoin principal (bc1…, 1… ou 3…).',
    required: 'A FloFi não conhece um endereço Bitcoin seu. Cole o endereço da rede Bitcoin principal que deve receber o BTC.',
    ambiguousAddress: 'Sua mensagem tem mais de um endereço Bitcoin. Envie somente o que deve receber o BTC.',
    outputAmount: 'A compra de Bitcoin é definida pelo valor que você gasta. Diga quanto usar, ex.: "Compre Bitcoin com 100 USDC na Base"; o BTC estimado aparece na Revisão.',
    ambiguousAmount: 'Escreva o valor sem separador de milhar (ex.: 1000 ou 1000,50), para que não haja dupla leitura.',
    noteUsd: (value: string, asset: string) => `US$${value} foi lido como ${value} ${asset} (uma stablecoin de dólar; o preço pode diferir levemente de US$1).`,
    noteNative: 'Você recebe BTC nativo na rede Bitcoin — nunca um token como WBTC ou cbBTC. Sua carteira assina; o provedor de rotas envia o BTC direto ao endereço, e a compra é concluída após 6 confirmações da rede Bitcoin.',
    noteAddress: (address: string) => `O BTC será enviado ao endereço Bitcoin ${address}. Confira: um pagamento em Bitcoin não pode ser revertido.`,
    noteReceiveOnly: 'A FloFi ainda não consegue enviar nem fazer bridge a partir desta carteira Bitcoin: para gastar, exporte a chave ou conecte a UniSat, a Xverse ou a Leather.',
    relativeUnavailable: 'Uma parte do seu saldo não pode ser calculada neste chat (nenhuma carteira está conectada aqui). Envie o valor exato, ex.: 100.',
    noteReview: 'O BTC estimado, o mínimo recebido, as taxas e a validade da cotação aparecem na Revisão, a partir de uma cotação real.',
  },
} as const;
const both = (pick: (c: (typeof COPY)['EN'] | (typeof COPY)['PT']) => string) => ({ EN: pick(COPY.EN), PT: pick(COPY.PT) });
/** Said where no wallet can resolve a share of the balance (the channels): the amount question asks for an exact amount. */
export const BUY_BITCOIN_RELATIVE_UNAVAILABLE = { EN: COPY.EN.relativeUnavailable, PT: COPY.PT.relativeUnavailable } as const;
/** The localized refusal of a Buy Bitcoin code (address, sell, fiat, unsupported asset). */
export function buyBitcoinRefusal(code: string, asset?: string): Readonly<Record<BuyBitcoinLanguage, string>> {
  return code === 'BUY_BITCOIN_SELL_UNSUPPORTED' ? both(c => c.sell) : code === 'BUY_BITCOIN_FIAT_AMOUNT' ? both(c => c.fiat)
    : code === 'BITCOIN_ADDRESS_TESTNET' ? both(c => c.testnet)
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
  const offered = buyBitcoinNetworksFor(draft.asset);
  if (!draft.source || !offered.includes(draft.source)) return ask('source', both(c => c.source(draft.asset!)), offered.map(k => UNIVERSAL_NETWORKS[k].name));
  const network = UNIVERSAL_NETWORKS[draft.source].name, asset = draft.asset;
  if (!draft.amount || draft.amount.kind === 'RELATIVE') return ask('amount', both(c => c.amount(asset, network)));
  if (draft.amount.kind === 'USD' && !STABLE.has(asset)) return ask('amount', { EN: COPY.EN.usdNotStable(asset, draft.amount.value), PT: COPY.PT.usdNotStable(asset, draft.amount.value) });
  // The amount must fit the asset (positive, at most its decimals) before anything is authored.
  try { checkedAmount(draft.amount.value, draft.amount.kind === 'USD' ? null : decimalsOf(draft)); }
  catch { return ask('amount', { EN: COPY.EN.amountInvalid(asset, decimalsOf(draft)), PT: COPY.PT.amountInvalid(asset, decimalsOf(draft)) }); }
  if (!draft.recipient) {
    const options = saved.filter(s => parseBitcoinAddress(s.address)).map(savedOption);
    return ask('recipient', options.length ? { EN: 'Which Bitcoin address should receive the BTC?', PT: 'Qual endereço Bitcoin deve receber o BTC?' } : both(c => c.recipient), options);
  }
  const value = draft.amount.value;
  const input: UniversalBridgeInput = { source: draft.source, destination: 'bitcoin', inputAsset: universalAssetReference(draft.source, asset), outputAsset: 'BTC', amount: value,
    recipient: draft.recipient, slippage: DEFAULT_SLIPPAGE, routing: 'RELAY' };
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): said after the choice, before anything is bought: FloFi cannot spend what this wallet will receive.
  const receiveOnly = saved.some(s => s.receiveOnly && parseBitcoinAddress(s.address)?.address === draft.recipient);
  // The irreversible destination comes first: every surface shows it even when it shortens the notes.
  const notes = (c: (typeof COPY)['EN'] | (typeof COPY)['PT']) => [c.noteAddress(draft.recipient!), ...receiveOnly ? [c.noteReceiveOnly] : [],
    ...draft.amount!.kind === 'USD' ? [c.noteUsd(value, asset)] : [], c.noteNative,
    ...asset === 'SOL' ? [c.noteSol] : [], c.noteReview];
  return { kind: 'READY', draft, input, sentence: universalChatSentence(input), notes: { EN: notes(COPY.EN), PT: notes(COPY.PT) } };
}
/** The copilot network id of a source network (what the existing balance shortcuts read). */
export const buyBitcoinCopilotNetwork = (key: UniversalSourceNetworkKey) => networkIdentity(UNIVERSAL_NETWORKS[key].chain)?.copilot ?? null;

/** Two amounts describe a comparison, never consent to an exact-input order. */
export function purchaseBudget(raw: string, selected?: string | null) {
  const text = fold(withoutIdentifiers(raw));
  if (RECURRING.test(text) || INFORMATIONAL.test(text)) return null;
  const buy = /\b(?:compr\w*|adquir\w*|buy(?:ing)?|purchase)\b/.exec(text);
  if (!buy) return null;
  const amounts = [...text.matchAll(/(?<![\w.,+-])(\d+(?:[.,]\d+)?)\s*(?:de\s+)?(?:(?:native|nativo)\s+)?([a-z][a-z0-9.]*[a-z0-9])\b/g)];
  const target = amounts.find(m => m.index > buy.index);
  const budget = amounts.find(m => m !== target);
  if (!target || !budget || amounts.length !== 2 || OTHER_REQUEST.test(text)) return null;
  const output = /^(?:bitcoin|xbt)$/.test(target[2]!) ? 'BTC' : target[2]!.toUpperCase();
  const input = assetKey(budget[2]!);
  const networks = catalogNetworksNamed(text);
  const named = UNIVERSAL_SOURCE_NETWORK_KEYS.filter(k => NETWORK_PATTERN[k].test(text) || networks.some(n => n.chain === UNIVERSAL_NETWORKS[k].chain));
  const unsupported = networks.some(n => n.environment !== 'MAINNET' || !named.some(k => UNIVERSAL_NETWORKS[k].chain === n.chain)) ||
    /\b(?:sepolia|devnet|testnet|polygon|avalanche|optimism|bsc)\b/.test(text);
  const source = unsupported ? undefined : named.length ? named.length === 1 ? named[0] : undefined :
    UNIVERSAL_SOURCE_NETWORK_KEYS.find(k => UNIVERSAL_NETWORKS[k].chain === networkIdentity(selected)?.chain);
  return { source, input, output, desired: decimalOf(target[1]!), budget: decimalOf(budget[1]!),
    ambiguous: GROUPED.test(target[1]!) || GROUPED.test(budget[1]!) };
}

export type PurchaseEstimate = { expected: string; minimum: string | null; inputDecimals: number; outputDecimals: number;
  publicQuote?: boolean; fees: readonly { amount: string; symbol: string; decimals: number; included: boolean }[]; provider: string; expiresAt?: string | undefined };

export function explainPurchase(p: NonNullable<ReturnType<typeof purchaseBudget>>, quote: PurchaseEstimate | null, language: BuyBitcoinLanguage) {
  const pt = language === 'PT', target = p.desired + ' ' + p.output, budget = p.budget + ' ' + p.input;
  const network = p.source ? UNIVERSAL_NETWORKS[p.source].name : '';
  if (p.ambiguous) return pt ? 'Confirme as quantidades sem separadores de milhar.' : 'Confirm the quantities without thousands separators.';
  if (!network) return pt ? `Em qual rede estão os ${budget} para comprar ${target}?` : `Which network holds the ${budget} for your ${target} purchase?`;
  if (!quote) return pt ? `Não consegui confirmar uma cotação de ${budget} para ${target} em ${network}. Nada foi preparado.` :
    `I couldn't verify a quote for ${target} with ${budget} on ${network}. Nothing was prepared.`;
  const wanted = BigInt(parseTokenAmount(p.desired, quote.outputDecimals)), received = BigInt(parseTokenAmount(quote.expected, quote.outputDecimals));
  const spend = BigInt(parseTokenAmount(p.budget, quote.inputDecimals));
  const cost = formatTokenAmount(String((wanted * spend + received - 1n) / received), quote.inputDecimals);
  const fees = quote.fees.map(f => formatTokenAmount(f.amount, f.decimals) + ' ' + f.symbol +
    (f.included ? pt ? ' (incluída)' : ' (included)' : pt ? ' (extra)' : ' (extra)')).join(', ');
  const conditions = [quote.provider, network, quote.publicQuote && (pt ? 'cotação pública' : 'public quote'), quote.minimum && (pt ? 'mínimo ' : 'minimum ') + quote.minimum + ' ' + p.output,
    fees, quote.expiresAt].filter(Boolean).join(' · ');
  return pt ? `${received < wanted ? 'O orçamento parece insuficiente. ' : ''}${budget} rendem cerca de ${quote.expected} ${p.output}. Pela mesma taxa, ${target} custariam cerca de ${cost} ${p.input}. ${conditions}. Taxas e preço podem mudar. Só a entrada é fixa. Para continuar, diga “comprar ${p.output} com ${budget} em ${network}” ou escolha outro orçamento.` :
    `${received < wanted ? 'The budget looks insufficient. ' : ''}${budget} buys about ${quote.expected} ${p.output}. At that rate, ${target} would cost about ${cost} ${p.input}. ${conditions}. Fees and prices can change. Only the input is fixed. To continue, say “buy ${p.output} with ${budget} on ${network}” or choose another budget.`;
}
