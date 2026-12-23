// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03 to B06): the ONE reading of a question about where funds can earn, for the web chat and Telegram alike, and the closed read it asks for. The
 * answers are written in `yield-chat-text.ts`; `yieldTurn` in `copilot-conversation.ts` joins the two.
 *
 * As `portfolio-intent.ts`, it is no list of sentences: the words are normalised and read as whose funds, which asset, network, protocol and kind of market, and what is asked of them
 * (a list, a comparison, one market, its history, what the person's own assets could earn, a deposit in one of the markets just listed). Its vocabulary is closed too (`strange`): one word this
 * subject does not use and the message is another reader's, or the model's, which has the same reads as tools. So a new way to ask is added by adding its words.
 *
 * It answers null for what is not such a question: what a yield IS, a condition or an alert, an order with its amount, borrowing, and somebody else's funds. What it returns is closed: ids
 * of markets, FloFi's own names of networks, protocols and assets, and a period. Never the person's words, a figure, or a name a provider wrote, so it may be stored and compared.
 *
 * English and Portuguese in full, Spanish for its common forms. Pure: no network, clock, wallet or model.
 */
import { networkIdentity } from './network-registry.ts';
import { asksYield, LATER_WORDS, namesOwnFunds, normalizedQuestion, NOT_TICKERS, phrase as w, PLAIN_WORDS, portfolioIntent, questionParts, STABLECOINS, wordEdits } from './portfolio-intent.ts';
import { aaveSupplyExecution, knownYieldMarketId, solanaSupplyExecution } from './yield-execution.ts';
import { HISTORY_POINTS_MAX, parseYieldMarketId, selectYieldMarkets, YIELD_LIMITS, type YieldCategory, type YieldHistoryResult, type YieldMarket, type YieldMarketsResult, type YieldQuery, type YieldReadPort,
  type YieldSourceStatus } from './yield-market.ts';
import { registeredLendingIds } from './yield-text.ts';

// ── What a question can be about ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Networks whose markets FloFi can read, as `domain/network-registry.ts` names them. */
export const YIELD_NETWORKS = Object.freeze(['ethereum', 'base', 'arbitrum-one', 'solana', 'robinhood'] as const);
/**
 * Which part of the markets: symbols in capitals (or `STABLECOINS`), network keys, protocols by the names below, kinds of market. `held` is where the person's own funds already are
 * ("my Aave position"), `idle` that they asked of the ones that earn nothing.
 */
export type YieldScope = { readonly assets?: readonly string[]; readonly networks?: readonly string[]; readonly protocols?: readonly string[]; readonly categories?: readonly YieldCategory[];
  readonly executable?: true; readonly sort?: 'TVL'; readonly held?: readonly string[]; readonly idle?: true };
/**
 * Which market of the list shown the words mean. Alone in `ids`, it is that one. Beside a `scope` (a protocol, network or asset the same words name) the list is whole, and what was said
 * both ways has to agree (`marketMeant`): `at` is the market the number points at, `near` the one "this market" means when it is in that part.
 */
export type YieldPlaceInList = { readonly ids?: readonly string[]; readonly at?: string; readonly near?: string };
export type YieldIntent =
  | { readonly kind: 'DISCOVER' | 'COMPARE' | 'HOLDINGS'; readonly scope: YieldScope; /** Markets of the list just shown, when those were meant. */ readonly ids?: readonly string[]; /** "Top 5": how many to list. */ readonly rows?: number;
    /** What it asks about comes from the person's own list, not from their words ("and on Solana?" after one of its markets), so the answer says what they hold as the list does. */ readonly ours?: true }
  | YieldPlaceInList & { readonly kind: 'INSPECT'; readonly scope: YieldScope }
  | YieldPlaceInList & { readonly kind: 'HISTORY'; readonly scope: YieldScope; readonly days: number; /** More was asked than is kept. */ readonly cut?: true; readonly ours?: true }
  /** A deposit in one of the markets shown, or in one named: FloFi reads the market again and either prepares its ordinary proposal or says why not. */
  | YieldPlaceInList & { readonly kind: 'PREPARE'; readonly scope: YieldScope; readonly ids: readonly string[]; readonly amount: string | null; readonly asset: string | null }
  /** The words name a protocol FloFi has no integration with, as the place of a deposit. */ | { readonly kind: 'NO_INTEGRATION'; readonly protocol: string }
  /** A number that is not in the list shown, or a protocol none of its markets is in. */ | { readonly kind: 'NOT_LISTED'; readonly position: number; readonly size: number; readonly protocol?: string }
  /** A network FloFi reads no market of. */ | { readonly kind: 'UNREAD'; readonly network: string }
  /** "Its history", with no market it could be about. */ | { readonly kind: 'WHICH'; readonly ask: 'INSPECT' | 'HISTORY' };

/** Every protocol a person can name here, by FloFi's name for it, with the ids its markets go by in the sources. FloFi can prepare a deposit in the first five only. */
const PROTOCOLS: readonly (readonly [name: string, words: string, ids: readonly string[]])[] = Object.freeze([
  ['Aave V3', 'aave(?: v3)?(?! v4)', ['aave-v3']], ['Kamino Lend', 'kamino(?: lend(?:ing)?)?|klend', ['kamino-lend']], ['Jupiter Lend', 'jupiter(?: lend(?:ing)?)?(?: earn)?', ['jupiter-lend']],
  ['Uniswap', 'uniswap(?: v[234])?|uni v[34]', ['uniswap-v3', 'uniswap-v4', 'uniswap-v2']], ['Orca', 'orca|whirlpools?', ['orca-dex']],
  ['Aave V4', 'aave v4', ['aave-v4']], ['Morpho', 'morpho(?: blue)?', ['morpho-blue', 'morpho-midnight']], ['Compound', 'compound(?: v[23])?(?! interest)', ['compound-v3', 'compound-v2']], ['Spark', 'spark(?: ?lend)?', ['sparklend', 'spark-savings']],
  ['Euler', 'euler(?: v2)?', ['euler-v2']], ['Fluid', 'fluid(?: lending)?', ['fluid-lending', 'fluid-lite', 'fluid-dex']], ['Moonwell', 'moonwell', ['moonwell-lending']], ['Dolomite', 'dolomite', ['dolomite']], ['Loopscale', 'loopscale', ['loopscale-lending']],
  ['Marginfi', 'marginfi', ['project-0-lending', 'marginfi-lst']], ['Solend', 'solend', ['save']], ['Lido', 'lido', ['lido']], ['Rocket Pool', 'rocket ?pool', ['rocket-pool']], ['ether.fi', 'ether ?\\.?fi', ['ether.fi-stake', 'ether.fi-liquid']],
  ['Jito', 'jito', ['jito-liquid-staking']], ['Marinade', 'marinade', ['marinade-liquid-staking']], ['Sanctum', 'sanctum', ['sanctum-infinity']], ['Ethena', 'ethena', ['ethena-usde']], ['Pendle', 'pendle', ['pendle-v2']], ['Yearn', 'yearn', ['yearn-finance']],
  ['Beefy', 'beefy', ['beefy']], ['Convex', 'convex', ['convex-finance']], ['Curve', 'curve', ['curve-dex', 'curve-llamalend']], ['Aerodrome', 'aerodrome', ['aerodrome-v1', 'aerodrome-slipstream', 'aero-slipstream']], ['Raydium', 'raydium', ['raydium-amm']],
  ['Meteora', 'meteora', ['meteora-dlmm', 'meteora-damm-v2']], ['Balancer', 'balancer', ['balancer-v2']], ['PancakeSwap', 'pancake ?swap', ['pancakeswap-amm-v3', 'pancakeswap-amm']], ['SushiSwap', 'sushi ?swap', ['sushiswap', 'sushiswap-v3']], ['GMX', 'gmx', ['gmx-evm', 'gmx-solana']]]);
const PROTOCOL_PATTERNS = PROTOCOLS.map(([name, words]) => [name, w(words)] as const);
/** Protocols FloFi has an integration with: a deposit in any of these keeps its own routing. */
const INTEGRATED: ReadonlySet<string> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend', 'Uniswap', 'Orca']);
export const integratedProtocol = (name: string): boolean => INTEGRATED.has(name);
/** Where people trade before they earn: named with no word for a rate, these are asked about as exchanges, which is another reader's. */
const EXCHANGES: ReadonlySet<string> = new Set(['Uniswap', 'Orca', 'Curve', 'Aerodrome', 'Raydium', 'Meteora', 'Balancer', 'PancakeSwap', 'SushiSwap', 'GMX']);
export const YIELD_PROTOCOLS: readonly string[] = Object.freeze(PROTOCOLS.map(([name]) => name));
const protocolIds = (names: readonly string[]): readonly string[] => PROTOCOLS.flatMap(([name, , ids]) => names.includes(name) ? ids : []);
/** A protocol by the id a source gives it, when it is one of these: any other id is a word somebody else wrote. */
export const knownProtocol = (id: string): boolean => PROTOCOLS.some(([, , ids]) => ids.includes(id));
/** Whether a sentence names a protocol people earn in. */
export const namesProtocol = (raw: string): boolean => protocolsIn(normalizedQuestion(raw)).length > 0;
const protocolsIn = (text: string): readonly string[] => PROTOCOL_PATTERNS.flatMap(([name, pattern]) => pattern.test(text) ? [name] : []);

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A rate, or earning one. "Rates" and "taxas" alone may be a network's fees, so they count only beside a protocol, a kind of market or "the highest". */
const EARNS = 'yields?|apys?|aprs?|interest(?: rates?)?|earn(?:s|ing)?|render(?:ia|iam)?|rende(?:m|ndo|ria|riam)?|rendimentos?|rentabilidade|rentabiliza(?:r|ndo)|juros|ganhar|ganar|rendir(?:ian?)?|rinden?|rendimientos?|interes(?:es)?|passive income|renda passiva', RATED = w(EARNS), RATE = w(`${EARNS}|returns?|retornos?`);
const LOOSE_RATE = w('rates?|taxas?|tasas?|pays?|paying|paga|pagam|pagando|pagan'), RANKED = w('best|better|highest|higher|top|most|more|melhor(?:es)?|maior(?:es)?|mais|mejor(?:es)?|mayor(?:es)?|mas');
const BEFORE_MARKETS = 'markets?|mercados?|vaults?|cofres?|pools?|protocols?|protocolos?|platforms?|plataformas?|options?|opcoes|opcao|opciones|opportunit(?:y|ies)|oportunidades?|places?|lugar(?:es)?|somewhere|anywhere|something|anything|algo|algum lugar|alguma coisa|products?|produtos?|sources?|fontes?';
const MARKETS = w(BEFORE_MARKETS);
const CATEGORY: readonly (readonly [YieldCategory, RegExp])[] = [['LIQUIDITY', w('pools?|lps?|liquidity|liquidez|piscinas?')], ['STAKING', w('(?:liquid )?staking|stake|restaking|lsts?')], ['VAULT', w('vaults?|cofres?')],
  ['LENDING', w('lending|lend|money markets?|(?:mercados?|protocolos?) de (?:emprestimos?|prestamos?)|supply(?:ing)?|emprestando')]];
const EXECUTABLE = w('(?:that |which )?(?:flofi|you) (?:can (?:do|execute|prepare|use)|supports?)|(?:i|we) can (?:do|use) (?:here|in flofi|with flofi)|(?:available |executable )?(?:in|on|with|through) flofi|executable|(?:na|pela|com a) flofi|(?:que )?a flofi (?:faz|executa|prepara|suporta|aceita|consegue (?:fazer|executar|preparar))|executave(?:l|is)|disponive(?:l|is) (?:aqui|na flofi)');
const BY_SIZE = w('largest|biggest|most liquid|(?:by|sorted by|ordered by) (?:tvl|size|liquidity)|maior(?:es)? (?:em )?(?:tvl|liquidez|tamanho|volume depositado)|(?:por|ordenad[oa]s? por) (?:tvl|tamanho|liquidez)|mais liquid[oa]s?|tvl');
const COMPARE = w('compar\\w*|vs|versus|against|contra|side by side|lado a lado|differences?|diferencas?|diferencia|(?:better|worse|higher|lower|more|less|melhor|pior|maior|menor|mais|menos|mejor|peor|mas) (?:\\w+ ){0,3}?(?:than|do que|que)|or|ou|between|entre');
const HISTORY = w('histor(?:y|ico|ical|ia|icos)|over (?:time|the)|chang(?:e|ed|es|ing)|mud(?:ou|aram|ando|anca|ancas)|vari(?:ou|aram|ando|acao|ation|ed)|evol(?:ucao|uiu|ution|ved|ucion)|trend(?:s|ed|ing)?|tendencia|charts?|graficos?|past|(?:last|ultim[oa]s?)(?! (?:apys?|aprs?|rates?|taxas?|tasas?|yields?|rendimentos?|lists?|listas?)(?![a-z0-9]))|previous|camb(?:io|iado|ios)|moved|movement|went|been|foi|era');
const SHOW = w('show|see|view|open|details?|detalhes?|detalle|about|sobre|tell|inspect|research|look(?: at| into)?|explore|mostr\\w*|ver|veja|abr[aei]\\w*|fal[ae]r?|dig[ao]|diz(?:er)?|conta(?:r|me)?|pesquis\\w*|olh\\w*|info(?:rmation|rmacoes)?|more|mais|muestra\\w*|dime|habla\\w*');
/** Funds that earn nothing where they are. */
const IDLE = w('idle|unused|uninvested|parad[oa]s?|ocios[oa]s?|sitting(?: around| idle| there| still)?|doing nothing|not earning(?: anything)?|sem (?:render|uso|fazer nada)|nao (?:esta|estao) rendendo|sin (?:usar|rendir)|quiet[oa]s?');
const DO_WITH = w('(?:do|done) with|fazer com|faco com|hacer con|hago con|put(?:ting)?|use');
/** Borrowing is another question, with its own reader. "Mercados de empréstimo" are lending markets. */
const BORROWING = w('borrow\\w*|loans?|debts?|dividas?|deudas?|emprestad[oa]|empres(?:tar|timos?)|prestamos?|collaterals?|colateral|garantias?|leverag\\w*|alavanc\\w*|loop\\w*|short|long|perps?');
/** What a rate IS, how it is worked out, and advice: the model's to answer, or FloFi's own explanation. */
const TAUGHT = w('what (?:is|are|does|do) (?:an? |the )?(?:apys?|aprs?|yields?|interest|staking|farming|lending|vaults?|pools?)(?! (?:of|on|for|in|at|from|now|today|there|rate|rates|right))|(?:o que|que) (?:e|sao|es|son|significa)|how (?:does|do|is|are)(?! (?:i|my|we)(?![a-z]))|como (?:funciona|se calcula|e calculad)\\w*|mean(?:s|ing)?|explain\\w*|expli(?:ca|que|car|came)|defin\\w*|difference between (?:apy|apr)|diferenca entre (?:apy|apr)|why|por ?que|should i|devo|deveria|debo|safe(?:st|r)?|segur[oa]s?|risk(?:s|y|ier)?|riscos?|riesgos?|recom\\w+|worth it|vale a pena');
/** Words of this subject with another meaning: a currency's rate, open interest, funding, and interest in a token. */
const OTHER_MEANINGS = w('open interest|interesse aberto|contratos (?:em )?abertos|contratos abiertos|funding|(?:taxa|tipo|cotacao) de cambio|(?:taxa|tasa|cotacao|valor) do dolar|tasa del dolar|exchange rates?|is there (?:any |much |a lot of )?interest in');
/** What was already earned is the person's own record, never a market's rate. */
const ALREADY_EARNED = w('(?:did|have) (?:i|we) (?:\\w+ )?(?:earn(?:ed)?|ma[dk]e|receive[d]?|gain(?:ed)?)|(?:i|we) (?:have )?(?:earned|made|received|gained)|did (?:my|our) (?:\\w+ ){0,3}?(?:return|earn|make|yield|pay|gain)|(?:eu |ja |nos )?(?:ganhei|ganhamos|recebi|recebemos|lucrei|lucramos)|gane|ganamos|recibi');
/** "How do I earn on Aave?" with nothing but the protocol asks how it works. */
const HOW_TO = /^(?:how (?:do|can|could|to|would)|como)(?![a-z])/, DIFFERENCE = w('differences?|diferencas?|diferencias?');
/** A token's own return is its price's: "BONK return over 30 days". Of a stablecoin, or beside a market or a place to put it, it is a rate. */
const RETURNS = w('returns?|retornos?'), PLACE_ASKED = w('where|onde|donde');
/** Told to do it, not asked where: "deposit my USDC in the best market" chooses nothing and is the model's to answer, with what it needs to ask. */
const ORDERED = /^(?:(?:please|pls|por favor|ok|okay|now|agora|then|entao|flofi) )*(?:(?:can|could|would) you |pode |quero |i want to |i would like to |let us )?(?:deposit|supply|put|invest|lend|stake|move|add|allocate|send|swap|buy|deposit(?:a|ar|e)|coloc(?:a|ar)|coloque|aplic(?:a|ar)|aplique|invest(?:e|ir)|invista|bot(?:a|ar|e)|mand(?:a|ar|e)|mov(?:a|er|e)|fornec(?:a|er)|forneca|pon(?:er)?|invierte|invertir)(?![a-z])/;
const QUESTION = w('where|which|what|how|onde|qual|quais|que|quanto|como|donde|cual|cuales|cuanto|is|are|can i|posso|puedo|existe|tem|ha|hay|there');
/** What the person's own position earns now: the portfolio's question. */
const EARNING_THERE = w('(?:am i|i am|are we|estou|estoy|estamos) (?:\\w+ )?(?:earning|making|getting|receiving|ganhando|recebendo|rendendo|ganando|recibiendo)');
/** How much of something they have, with no word for a rate, is asked of the portfolio whatever it is in ("how much do I have in staking"). */
const HOW_MUCH_HELD = w('how (?:much|many) (?:\\w+ ){0,3}?(?:do|did) (?:i|we) (?:have|hold|own)|quant[oa]s? (?:\\w+ ){0,3}?(?:tenho|temos|possuo)|cuant[oa]s? (?:\\w+ ){0,3}?(?:tengo|tenemos)');
/** Words this subject adds to the ones any sentence has (`PLAIN_WORDS`). */
const EXTRA: ReadonlySet<string> = new Set(('to for more less than put putting place park find get getting give make making made work working use using possible would should like want need money funds fund cash balance capital wallet portfolio tokens token coins coin crypto cryptos assets asset holdings deposit deposits deposited supply supplied position positions '
  + 'primeiros primeiras primeros primeras usd one rate current live latest available good great decent offering offer offers offered paid out per year yearly annual annually percent market size list listing lists sort sorted order ordered by search looking look compare compared comparing rank ranking chart graph period month months week weeks day days year years first anything there here me us '
  + 'posso puedo quanto quanta quantos cuanto cuanta poderia para por mais menos que do com sem pra colocar coloco botar aplicar aplico investir invisto investimento deixar deixo guardar encontrar encontra achar acha buscar busca procurar procura render dinheiro grana fundos saldo carteira portfolio moeda moedas ativo ativos cripto criptos criptomoedas posicao posicoes deposito depositos depositar valor taxa taxas atual atuais pode '
  + 'melhor melhores maior maiores alto alta altos altas disponivel disponiveis bom boa bons boas ano mes meses dia dias semana semanas lista listar liste listas quero queria gostaria preciso saber dar dando da fazer faco faz faca podem poderia poderiam possivel oferece oferecem oferecendo esta estao atualmente agora hoje desse dessa deste desta nesse nessa neste nesta mercado sao por favor '
  + 'mejor mejores mayor mayores puedo poner pongo dinero fondos monedas activos encontrar buscar mercado mercados tasa tasas ahora mis mi quiero ofrece ofrecen posicion depositar invertir invierto').split(/\s+/));
const OWN_WORDS = w('my|mine|our|meus?|minhas?|nossos?|nossas?|mis?|i (?:have|hold|own)|(?:eu )?tenho|tengo');
/** What of theirs the person means: a protocol named as where it already is, never as where it could go. */
const heldIn = (text: string, names: readonly string[]): readonly string[] => PROTOCOLS.flatMap(([name, words]) => names.includes(name)
  && (w(`(?:positions?|posicao|posicoes|posicion|deposits?|depositos?|supplied|deposited|depositad[oa]s?|tenho|have) (?:(?:in|on|at|to|with|na|no|em|en|da|do|de|usdc|usdt|eth|weth|sol) ){0,2}(?:${words})`).test(text) || w(`(?:my|meus?|minhas?|mis?) (?:\\w+ ){0,2}?(?:${words})(?: (?:positions?|deposits?|supply|usdc|usdt|eth|sol))?`).test(text)) ? [name] : []);

// ── Which part ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const TICKER = /(?<![A-Za-z0-9])\$?([A-Z][A-Z0-9]{1,9}(?:\.e)?|[a-z]{1,3}[A-Z][A-Za-z0-9]{1,8})(?![A-Za-z0-9])/g;
/** Capital words that are this subject's and no token. */
const NOT_ASSETS: ReadonlySet<string> = new Set(['APYS', 'APRS', 'TOP', 'BEST', 'AND', 'ON', 'IN', 'FOR', 'THE', 'WHAT', 'WHERE', 'SHOW', 'ME', 'MY', 'ONDE', 'QUAL', 'QUAIS', 'NA', 'NO', 'DE', 'DA', 'DO', 'EM', 'COM', 'PARA', 'DEFILLAMA', 'FLOFI', 'VS', 'OR', 'OU', 'IS', 'CAN', 'LST', 'LSTS', 'CDI', 'CDB', 'SELIC', 'IPCA']);
type Parts = { readonly scope: YieldScope; readonly unread: string | null; /** Tokens read from the words, so they are not strange. */ readonly named: ReadonlySet<string> };
function partsIn(raw: string, text: string): Parts {
  const read = questionParts(raw, text), assets = new Set<string>(read.assets ?? []), named = new Set<string>(read.named ?? []), protocols = protocolsIn(text);
  if (/(?<![A-Za-z])USDC\.e(?![A-Za-z])/i.test(raw)) { assets.delete('USDC'); assets.add('USDC.E'); }
  const letters = raw.replace(/[^A-Za-z]/g, ''), shouted = letters.length > 12 && letters.replace(/[^A-Z]/g, '').length > letters.length * 0.6;
  for (const { 1: ticker } of raw.matchAll(TICKER)) {
    const symbol = ticker!.toUpperCase(), written = symbol.toLowerCase();
    // "BTC" is read as Bitcoin already; a protocol's or a network's name in capitals is not a token.
    if (shouted || NOT_TICKERS.has(symbol) || NOT_ASSETS.has(symbol) || assets.has(symbol) || protocolsIn(written).length || networkIdentity(written) || PLAIN_WORDS.has(written) || EXTRA.has(written)) continue;
    assets.add(symbol); named.add(written);
  }
  // A bank's rate is a word in capitals too, and no token of a market here.
  for (const symbol of [...assets]) if (NOT_ASSETS.has(symbol)) { assets.delete(symbol); named.delete(symbol.toLowerCase()); }
  // "Aave" and "orca" are here the protocol, whatever `portfolio-intent` reads in a balance question.
  for (const name of protocols) for (const [, , ids] of PROTOCOLS.filter(([other]) => other === name)) for (const id of ids) assets.delete(id.split('-')[0]!.toUpperCase());
  const networks = (read.networks ?? []).filter(key => (YIELD_NETWORKS as readonly string[]).includes(key)), categories = CATEGORY.flatMap(([category, pattern]) => pattern.test(text) ? [category] : []);
  const elsewhere = read.unread?.kind === 'NETWORK' ? read.unread.name : read.networks?.includes('bitcoin') ? 'Bitcoin' : null;
  for (const word of elsewhere?.toLowerCase().split(' ') ?? []) named.add(word);
  return { named, unread: elsewhere, scope: { ...assets.size ? { assets: [...assets].slice(0, ASSETS_MAX) } : {}, ...networks.length ? { networks } : {}, ...protocols.length ? { protocols } : {},
    ...categories.length ? { categories } : {}, ...EXECUTABLE.test(text) ? { executable: true as const } : {}, ...BY_SIZE.test(text) ? { sort: 'TVL' as const } : {} } };
}
/** The most assets one question compares. */
const ASSETS_MAX = 3;
const NUMBERS: Readonly<Record<string, number>> = { a: 1, one: 1, um: 1, uma: 1, un: 1, two: 2, dois: 2, duas: 2, dos: 2, three: 3, tres: 3, six: 6, seis: 6, seven: 7, sete: 7, siete: 7, twelve: 12, doze: 12, thirty: 30, trinta: 30, ninety: 90, noventa: 90 };
const PERIOD = /(?<![a-z0-9])(?:(\d{1,4}|[a-z]+) )?(d|days?|dias?|weeks?|semanas?|months?|mes(?:es)?|years?|anos?)(?![a-z0-9])|(?<![a-z0-9])(\d{1,4})(d|w|m|y)(?![a-z0-9])/g;
export const YIELD_HISTORY_DAYS = 30;
/** The period the words name, in days: 30 when none is, and never fewer than a week, which holds too few readings to show. */
function periodIn(text: string): { readonly days: number; readonly cut?: true; readonly stated: boolean } {
  for (const match of text.matchAll(PERIOD)) {
    const [, many, unit, count, short] = match, size = { d: 1, w: 7, s: 7, m: 30, y: 365, a: 365 }[(unit ?? short!)[0]!]!, written = many ?? count, number = written === undefined ? 1 : /^\d+$/.test(written) ? Number(written) : NUMBERS[written] ?? 1;
    const days = number * size;
    if (days > 0) return { days: Math.min(Math.max(days, 7), 365), stated: true, ...days > 365 ? { cut: true as const } : {} };
  }
  return { days: YIELD_HISTORY_DAYS, stated: false };
}

// ── The list just shown ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What a next question may refer to: the ids of the markets numbered last, in that order, and the closed scope they were asked with. Never a rate, a name or a holding.
 * `focus`: the one market shown on its own since, which is what "this market" and "its history" mean; the numbers keep meaning the list. `last`: that answer is still the last thing said, which is what "and on Solana?" needs; a number refers to the list for as long as no other list replaced it.
 * `key`: whose holdings the list was compared with, for a list that was; it is nobody's once the wallets, the account or the grant are others.
 */
export type YieldContext = { readonly ids: readonly string[]; readonly focus?: string; readonly ask: 'DISCOVER' | 'COMPARE' | 'INSPECT' | 'HISTORY' | 'HOLDINGS'; readonly scope: YieldScope; readonly days?: number; readonly last?: true; readonly key?: string };
const LISTED_MAX = 20;
/** The most answers of the yield tools one turn shows, and the most markets they number together. */
export const YIELD_CARD_LIMITS = Object.freeze({ cards: 3, markets: LISTED_MAX, /** Characters, beside a channel message's own words. */ room: Object.freeze({ WEB: 16_000, TELEGRAM: 2_400 }) });
const ORDINALS: readonly (readonly [number, string])[] = [[1, 'first|1st|primeir[oa]|primer[oa]?'], [2, 'second|2nd|segund[oa]'], [3, 'third|3rd|terceir[oa]|tercer[oa]?'], [4, 'fourth|4th|quart[oa]|cuart[oa]'], [5, 'fifth|5th|quint[oa]'], [6, 'sixth|6th|sext[oa]'],
  [7, 'seventh|7th|setim[oa]|septim[oa]'], [8, 'eighth|8th|oitav[oa]|octav[oa]'], [9, 'ninth|9th|non[oa]|noven[oa]'], [10, 'tenth|10th|decim[oa]']];
const FIRST_MANY = w('(?:first|primeir[oa]s|primer[oa]s) (two|three|four|2|3|4|dois|duas|tres|quatro|dos|cuatro)|(two|three|four|2|3|4|dois|duas|tres|quatro|dos|cuatro) (?:first|primeir[oa]s|primer[oa]s)'), MANY: Readonly<Record<string, number>> = { two: 2, dois: 2, duas: 2, dos: 2, three: 3, tres: 3, four: 4, quatro: 4, cuatro: 4,
  five: 5, cinco: 5, six: 6, seis: 6, seven: 7, sete: 7, siete: 7, eight: 8, oito: 8, ocho: 8, nine: 9, nove: 9, nueve: 9, ten: 10, dez: 10, diez: 10 };
const PERIOD_WORD = '(?:d|days?|dias?|weeks?|semanas?|months?|mes(?:es)?|years?|anos?|hours?|horas?|quarters?|trimestres?)(?![a-z0-9])';
/** "Top 10", "the best 3 markets", "os 3 melhores": how many are wanted, and never a place in the list above. */
const RANKING = 'top|best|highest|largest|biggest|melhores|maiores|principais|mejores|mayores', COUNTED = 'markets|mercados|yields|apys|rates|taxas|tasas|pools|vaults|cofres|options|opcoes|opciones|protocols|protocolos|places|lugares|opportunities|oportunidades|rendimentos|rendimientos', SEVERAL = `\\d{1,2}|${Object.keys(MANY).join('|')}`;
const COUNT = new RegExp(`(?<![a-z0-9.])(?:(${RANKING}) (${SEVERAL})(?![a-z0-9%.])|(${SEVERAL}) (?=(?:${RANKING}|(?!${PERIOD_WORD})(?:[a-z]+ )?(?:${COUNTED}))(?![a-z0-9])))`);
/** The words without how many rows they ask for, and that number. */
function countedIn(text: string): { readonly text: string; readonly rows: number | null } {
  const match = COUNT.exec(text), written = match && (match[2] ?? match[3])!, rows = written ? MANY[written] ?? Number(written) : null;
  return !match || !rows ? { text, rows: null } : { rows, text: `${text.slice(0, match.index)}${match[1] ?? ''}${text.slice(match.index + match[0].length)}`.replace(/ {2,}/g, ' ').trim() };
}
const NUMBERED = /(?<![a-z0-9.])(?:(?:number|numero|no\.?|n|market|mercado|option|opcao|opcion) )?(\d{1,2})(?:st|nd|rd|th)?(?![a-z0-9%.])/g;
/** "The last one" is a place; "last month", "the last 7 days", "o último APY" and "the last list" are not. */
const LAST_ONE = w(`(?:last|ultim[oa])(?: one)?(?! (?:(?:_+|\\d+|${[...Object.keys(MANY), 'one', 'um', 'uma', 'un', 'una', 'few', 'couple of', 'poucos', 'poucas'].join('|')}) ?)?(?:${PERIOD_WORD}|(?:times?|vez(?:es)?|apys?|aprs?|rates?|taxas?|tasas?|yields?|rendimentos?|readings?|leituras?|lists?|listas?|answers?|respostas?|messages?)(?![a-z0-9])))`);
const POINTED = w(`(?:this|that|the same|esse|essa|este|esta|aquele|ese|esa|o mesmo|a mesma)(?! ${PERIOD_WORD}) (?:one|market|vault|pool|apy|rate|yield|protocol|mercado|cofre|taxa|rendimento|protocolo|tasa)?|(?:this|that|it|its|dele|dela|disso|desse|dessa|deste|desta|nele|nela|nesse|nessa|neste|nesta|isso|eso)(?! ${PERIOD_WORD})(?: (?:one|market|mercado|apy|taxa))?`), THEM = w('them|both|these|those|all of them|the two|eles|elas|ambos|ambas|os dois|as duas|todos|todas|ellos|ellas|los dos|esses|essas|estes|estas');
/** The markets of the list the words point at, and the words that did it. `beyond`: a number the list does not have. */
function pointedAt(text: string, context: YieldContext): { readonly ids: readonly string[]; readonly beyond: number | null; readonly many: boolean; readonly rest: string } {
  // "In 30 days" and "5%" hold no place of the list.
  const size = context.ids.length, many = FIRST_MANY.exec(text), whole = text.replace(PERIOD, stretch => stretch.replace(/\d/g, '_')).replace(/\d+(?:\.\d+)?(?= ?%)/g, '_');
  if (many) { const count = MANY[(many[1] ?? many[2])!] ?? Number(many[1] ?? many[2]); return { ids: context.ids.slice(0, count), beyond: count > size ? count : null, many: true, rest: text.replace(many[0], ' ') }; }
  const positions: number[] = [];
  let rest = whole;
  for (const [at, words] of ORDINALS) if (w(words).test(rest)) { positions.push(at); rest = rest.replace(new RegExp(w(words).source, 'g'), ' '); }
  if (size && LAST_ONE.test(rest)) { positions.push(size); rest = rest.replace(LAST_ONE, ' '); }
  if (!positions.length) rest = rest.replace(NUMBERED, (_, number: string) => { positions.push(Number(number)); return ' '; });
  const beyond = positions.find(at => at < 1 || at > size) ?? null;
  return { ids: beyond === null ? [...new Set(positions)].map(at => context.ids[at - 1]!) : [], beyond, many: positions.length > 1, rest: rest === whole ? text : rest };
}
/** The part of a question that tells one market of a list from another: what it names, never how it is ordered or what kind of thing it is called ("the second pool" of a list of lending markets). */
const namedPart = ({ assets, networks, protocols }: YieldScope): YieldScope => ({ ...assets?.length ? { assets } : {}, ...networks?.length ? { networks } : {}, ...protocols?.length ? { protocols } : {} });
/** The market at a place, or beside other words that name one the whole list, for the two to be checked against each other once its markets are read. */
const placedIn = (context: YieldContext, id: string, scope: YieldScope, by: 'at' | 'near' = 'at'): { readonly scope: YieldScope; readonly ids: readonly string[]; readonly at?: string; readonly near?: string } =>
  filled(scope) ? { scope, ids: context.ids.includes(id) ? context.ids : [...context.ids, id], [by]: id } : { scope: {}, ids: [id] };

// ── A closed vocabulary ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const everywhere = (pattern: RegExp) => new RegExp(pattern.source, 'g');
const SUBJECT: readonly RegExp[] = [RATE, LOOSE_RATE, RANKED, MARKETS, ...CATEGORY.map(([, pattern]) => pattern), EXECUTABLE, BY_SIZE, COMPARE, HISTORY, SHOW, IDLE, DO_WITH, POINTED, THEM, ...ORDINALS.map(([, words]) => w(words)), FIRST_MANY, ...PROTOCOL_PATTERNS.map(([, pattern]) => pattern), LAST_ONE, w('last|ultim[oa]s?|(?:i will )?take(?: a look)?|pick|choose|escolh(?:o|er|a)'),
  w('stablecoins?|stables?|moedas? estave(?:l|is)|monedas? estables?|estaveis|ethereum|base|arbitrum(?: one)?|solana|robinhood(?: chain)?|bitcoin|mainnet|networks?|chains?|redes?|evms?|(?:em|in|en) (?:dolar|dollar)|passive|passiva|renda|income|v3|usdc e|wrapped|yield farming|farming|farms?|defi|(?:do|que) que|have to|como (?:eu )?(?:posso|faco)|how (?:can|do) i|_+ ?(?:d|days?|dias?|weeks?|semanas?|months?|mes(?:es)?|years?|anos?)|_+ ?[dwmy]'), OWN_WORDS].map(everywhere);
/** The market the words mean by "this" or "it": the one shown on its own, or the only one there is. Once something else was answered, "it" is that, whatever the older list holds. */
const pointedOne = (context: YieldContext): string | null => !context.last ? null : context.focus ?? (context.ids.length === 1 ? context.ids[0]! : null);
/** Whether the message has a word this subject does not use, or a number that is neither a period nor a place in the list. */
function strange(text: string, named: ReadonlySet<string>): boolean {
  const known = new Uint8Array(text.length);
  for (const pattern of [...SUBJECT, PERIOD]) for (const match of text.matchAll(pattern)) known.fill(1, match.index, match.index + match[0].length);
  for (const match of text.matchAll(/[^\s']+/g)) {
    const item = match[0].replace('$', '');
    if (!PLAIN_WORDS.has(item) && !EXTRA.has(item) && !SYMBOL_WORDS.has(item) && !named.has(item) && !known.subarray(match.index, match.index + match[0].length).every(Boolean)) return true;
  }
  return false;
}
/** Symbols `questionParts` reads whatever their case. */
const SYMBOL_WORDS: ReadonlySet<string> = new Set('usdc usdt dai usdg pyusd eurc usds usde weth wsteth steth reth cbeth wbtc cbbtc tbtc sol wsol jitosol msol bonk wif jup pyth pepe shib doge eth ether ethers tether btc bitcoins arb'.split(' '));

// ── The question ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ADDRESS = /0x[0-9a-fA-F]{40}|(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/;
const OTHERS = w('his|her|their|dele|dela|someone|somebody|alguem|friend|amig[oa]|whales?|baleias?|vitalik');
/** "Rate USDC to SOL": what one token is worth in another, or a swap, never what either earns. */
function trades(raw: string, text: string): boolean {
  const { named } = partsIn(raw, text), token = (word: string) => SYMBOL_WORDS.has(word) || named.has(word) && !networkIdentity(word);
  return [...text.matchAll(/(?<![a-z0-9])(?=([a-z][a-z0-9.]{1,11}) (?:to|into|for|por|para|a|x) ([a-z][a-z0-9.]{1,11})(?![a-z0-9]))/g)].some(([, from, to]) => from !== to && token(from!) && token(to!));
}
/** What the message is not, whatever it names. */
const anotherReader = (raw: string, text: string): boolean => !text || raw.length > 400 || ADDRESS.test(raw) || LATER_WORDS.test(text) || TAUGHT.test(text) || OTHER_MEANINGS.test(text) || ALREADY_EARNED.test(text) || trades(raw, text) || BORROWING.test(text.replace(everywhere(CATEGORY[3]![1]), ' ')) || OTHERS.test(text) && !POINTED.test(text);
const filled = (scope: YieldScope): boolean => Boolean(scope.assets?.length || scope.networks?.length || scope.protocols?.length || scope.categories?.length || scope.executable);
/** Whether the words ask about rates at all: of any market, of a protocol's, or where something earns. */
function topical(text: string, scope: YieldScope): boolean {
  if (asksYield(text) || RATE.test(text) && filled(scope)) return true;
  const kind = Boolean(scope.categories?.some(category => category !== 'LIQUIDITY')), named = Boolean(scope.protocols?.length || kind);
  if (MARKETS.test(text) && (kind && (scope.assets?.length || scope.networks?.length) || scope.executable && filled({ ...scope, executable: undefined as never }))) return true;
  return LOOSE_RATE.test(text) && (named || RANKED.test(text) && filled(scope)) || w('staking').test(text) && Boolean(scope.assets?.length) && text.split(' ').length <= 3;
}
function standing(raw: string, text: string, rows: number | null = null): YieldIntent | null {
  const { scope, unread, named } = partsIn(raw, text), own = namesOwnFunds(text), idle = IDLE.test(text), protocols = scope.protocols ?? [];
  if (strange(text, named) || ORDERED.test(text) && !(QUESTION.test(text) && /\?/.test(raw))) return null;
  // "My idle USDC", "o que fazer com meu USDC parado?": what is idle, asked with nothing else, is asked to be put to use. How much of it there is stays the portfolio's question.
  const unused = own && idle && !w('how (?:much|many)|quant[oa]s?|cuant[oa]s?|list|lista|which (?:tokens|assets)|quais').test(text) && (DO_WITH.test(text) || text.split(' ').length <= 5);
  const compared = COMPARE.test(text) && protocols.length > 1, topic = topical(text, scope), at = POINTED.test(text) && HISTORY.test(text) && RATE.test(text);
  // What they hold, and what it earns now, is the portfolio's to answer.
  if (EARNING_THERE.test(text) || HOW_MUCH_HELD.test(text) && !RATED.test(text) || !unused && !asksYield(text) && portfolioIntent(raw) !== null) return null;
  if (at && !filled(scope)) return { kind: 'WHICH', ask: 'HISTORY' };
  const rated = RATED.test(text);
  if (!own && !unused && (!rated && protocols.some(name => EXCHANGES.has(name)) || compared && DIFFERENCE.test(text) && !rated && !LOOSE_RATE.test(text) && !scope.assets?.length || HOW_TO.test(text) && !scope.assets?.length && !scope.networks?.length
    || RETURNS.test(text) && !rated && !protocols.length && !scope.categories?.length && !MARKETS.test(text) && !RANKED.test(text) && !PLACE_ASKED.test(text) && Boolean(scope.assets?.length) && !scope.assets!.every(symbol => STEADY.has(symbol)))) return null;
  if (!topic && !unused && !compared && !(protocols.length && (MARKETS.test(text) && SHOW.test(text)))) return null;
  if (unread && !scope.networks?.length) return { kind: 'UNREAD', network: unread };
  if (own || unused) {
    const held = heldIn(text, protocols), into = protocols.filter(name => !held.includes(name)), { protocols: _named, categories: _kinds, ...rest } = scope; void _named; void _kinds;
    return { kind: 'HOLDINGS', scope: { ...rest, ...held.length ? { held } : {}, ...into.length ? { protocols: into } : {}, ...idle ? { idle: true as const } : {} } };
  }
  if (HISTORY.test(text) && (topic || protocols.length > 0 && Boolean(scope.assets?.length)) && !RANKED.test(text)) { const { days, cut } = periodIn(text); return { kind: 'HISTORY', scope, days, ...cut ? { cut } : {} }; }
  if (compared) return { kind: 'COMPARE', scope };
  // One market: a protocol and an asset, or the words for "tell me about it".
  if (protocols.length === 1 && !rows && (scope.assets?.length === 1 && scope.assets[0] !== STABLECOINS || SHOW.test(text) && w('markets?|mercados?|vaults?|cofres?').test(text) && !RANKED.test(text))) return { kind: 'INSPECT', scope: scope.assets?.length ? scope : { ...scope, sort: 'TVL' } };
  // "What is the APY on Aave?" names no asset: its largest markets say more of it than its rarest ones.
  return { kind: 'DISCOVER', scope: protocols.length && !scope.assets?.length && !scope.sort && !RANKED.test(text) ? { ...scope, sort: 'TVL' } : scope, ...rows ? { rows } : {} };
}
/** Coins held for their steady price: a return on one is its yield. */
const STEADY: ReadonlySet<string> = new Set([STABLECOINS, 'USDC', 'USDT', 'DAI', 'USDS', 'USDG', 'PYUSD', 'EURC', 'USDE', 'USDC.E', 'GHO', 'RLUSD']);

/** Told to deposit, and choosing a market of the list, which is a deposit only while nothing else is asked of it ("quero o segundo", never "quero ver o segundo"). */
const DEPOSITS = 'deposit(?:a|ar|e)?|supply|put|invest(?:e|ir)?|invista|lend|add|allocate|stake|coloc(?:a|ar)|coloque|aplic(?:a|ar)|aplique|bot(?:a|ar|e)|fornec(?:a|er|e)|pon(?:er)?|prepar(?:e|a|ar)', CHOOSES = 'use|usar|usa|go with|choose|pick|escolh(?:o|er|a)|vou de|fico com|i will take|quero';
const DEPOSIT = w(`${DEPOSITS}|${CHOOSES}`), DEPOSIT_VERB = w(DEPOSITS);
const BARE_AMOUNT = new RegExp(`(?<![a-z])(?:${DEPOSITS}) (?:only |just |so |apenas )?\\$?\\d+(?:\\.\\d+)?(?![a-z0-9.])`), BARE_CHOICE = new RegExp(`(?<![a-z])(?:${CHOOSES}) (?:only |just |so |apenas )?\\$?\\d+(?:\\.\\d+)?(?![a-z0-9.])`);
/** Asking to see something of a market, whatever verb is beside it: "quero ver o histórico do segundo", "show the supply rate of the 2nd". */
const TO_READ = w('show|see|view|details?|detalhes?|detalle|about|sobre|tell|inspect|research|look(?: at| into)?|explore|mostr\\w*|ver|veja|fal[ae]r?|dig[ao]|conta(?:r|me)?|pesquis\\w*|olh\\w*|info(?:rmation|rmacoes)?|saber|know|muestra\\w*|dime|habla\\w*|histor(?:y|ico|ial|ia)|charts?|graficos?|compar\\w*|apys?|aprs?|rates?|taxas?|tasas?|yields?|rendimentos?|juros|interest');
/** A place among things that are no markets: "the second wallet", "carteira 2", "the first token". */
const NO_MARKET = w(`(?:${ORDINALS.map(([, words]) => words).join('|')}|last|ultim[oa]|\\d{1,2}(?:st|nd|rd|th)?) (?:wallets?|carteiras?|carteras?|accounts?|contas?|cuentas?|tokens?|coins?|moedas?|positions?|posicao|posicoes|posicion|steps?|passos?)|(?:wallet|carteira|cartera|account|conta) (?:number |numero )?\\d{1,2}`);
const STARTS_ASKING = /^(?:(?:and|e|y|ok|so|entao) )?(?:where|which|what|how|onde|qual|quais|quanto|quanta|como|donde|cual|cuales|cuanto|(?:can|could|may|should|do|did) i|posso|puedo|is|are|does)(?![a-z])/;
const AMOUNT = /(?<![\d.,])(\d{1,30}(?:[.,]\d{1,18})?)(?![\d.,]*\d)(?!(?:st|nd|rd|th|º|ª|o\b|a\b|%| ?%))/;
/**
 * The amount written before the place ("deposit 100 USDC in the 2nd") or before an asset ("deposit 5 USDC"), as FloFi's grammar takes it; null when none is, or when it can be read two ways
 * ("1,000"): FloFi then asks for it. `place`: the words with the amount taken out, so its digits are never a position.
 */
function amountIn(raw: string): { readonly amount: string | null; readonly place: string; readonly written: boolean } {
  const match = new RegExp(`${AMOUNT.source}(?=\\s*(?:\\$?[A-Za-z][A-Za-z0-9.]{1,9})?\\s+(?:in|into|to|on|no|na|nos|nas|em|en|with|com|from|do|da|of|de)\\b)`, 'i').exec(raw) ?? [...raw.matchAll(new RegExp(`${AMOUNT.source}(?=\\s*\\$?([A-Za-z][A-Za-z0-9.]{1,9})(?![A-Za-z0-9]))`, 'gi'))].find(found => (partsIn(found[2]!, normalizedQuestion(found[2]!)).scope.assets ?? []).length > 0);
  if (!match) return { amount: null, place: raw, written: false };
  const written = match[1]!, clear = !/,\d{3}$/.test(written), amount = written.replace(',', '.').replace(/^0+(?=\d)/, '');
  return { amount: clear && /[1-9]/.test(amount) ? amount : null, place: raw.slice(0, match.index) + raw.slice(match.index + written.length), written: true };
}
/** The asset a deposit in a market FloFi registers takes, by the label its request writes; null for any other market. */
const registeredAsset = (id: string): string | null => { const ref = parseYieldMarketId(id), execution = ref?.kind === 'AAVE' ? aaveSupplyExecution(ref.network, ref.asset) : ref?.kind === 'SOLANA_LENDING' ? solanaSupplyExecution(ref.marketId) : null; return execution?.kind === 'EXECUTABLE' ? execution.asset.toUpperCase() : null; };
/**
 * "Deposit 100 USDC in the first", "coloca 50 na segunda": a deposit in a market of the list. Null when the words are not one, and then the message is an order like any other. A number, or "this
 * market", beside a protocol or a network carries both (`placedIn`): the market the person did not name is never prepared.
 */
function deposit(raw: string, text: string, context: YieldContext | null): YieldIntent | null {
  if (!DEPOSIT.test(text) || QUESTION.test(text) && /\?/.test(raw) || STARTS_ASKING.test(text)) return null;
  const { amount, place, written } = amountIn(raw), { text: at, rows } = countedIn(normalizedQuestion(place)), { scope, named, unread } = partsIn(place, at), protocols = scope.protocols ?? [], [protocol] = protocols, assets = (scope.assets ?? []).filter(symbol => symbol !== STABLECOINS), asset = assets[0] ?? null;
  if (rows || assets.length > 1 || NO_MARKET.test(at) || TO_READ.test(text) && !(written && DEPOSIT_VERB.test(text))) return null;
  const part: YieldScope = { ...scope.networks?.length ? { networks: scope.networks } : {}, ...protocols.length ? { protocols } : {} };
  if (!context?.ids.length) {
    // Named, with an amount, in a protocol FloFi cannot act on: said at once, so nothing puts another protocol in its place.
    return written && protocols.length === 1 && !INTEGRATED.has(protocol!) && !strange(at.replace(DEPOSIT, ' '), named) ? { kind: 'NO_INTEGRATION', protocol: protocol! } : null;
  }
  // "Deposit 5" is an amount, whatever list is above it; and once something else was said, so is "use 5". A place is "in 5", "number 5", "the 5th", or a bare number right after the list.
  if (BARE_AMOUNT.test(at) || !context.last && BARE_CHOICE.test(at)) return null;
  const found = pointedAt(at, context), rest = found.rest.replace(DEPOSIT, ' ').replace(w('half|metade|mitad|all|tudo|tod[oa]s?|everything|max(?:imo)?'), ' ');
  if (strange(rest, named)) return null;
  const asked = { kind: 'PREPARE' as const, amount, asset }, one = POINTED.test(at) ? pointedOne(context) : null, meant = found.ids.length === 1 ? found.ids[0]! : one;
  if (found.beyond !== null) return { kind: 'NOT_LISTED', position: found.beyond, size: context.ids.length };
  if (found.many || found.ids.length > 1) return null;
  if (meant) return unread ? { kind: 'UNREAD', network: unread } : { ...asked, ...placedIn(context, meant, part) };
  // "In the Aave one", or a protocol outside FloFi: the markets shown decide which it is, read again before anything is prepared.
  const named_ = w('ones?|market|mercado|vault|cofre|pool').test(at), provided = context.ids.some(id => id.startsWith('defillama:'));
  if (protocols.length !== 1 || !(written || named_)) return null;
  if (!INTEGRATED.has(protocol!)) return provided ? { ...asked, scope: part, ids: context.ids } : { kind: 'NO_INTEGRATION', protocol: protocol! };
  // One FloFi works with is an order of its own ("supply 100 USDC to Aave"): the list answers for it only when it was just shown, or is meant ("the Aave one"), and holds exactly one such
  // market. Several that are meant are asked about; anything else, a whole order with its network included, is read as any order is.
  if (unread || scope.networks?.length && !named_) return null;
  const matching = context.ids.filter(id => { const place_ = placeOf(id); return place_ !== null && protocolIds(protocols).includes(place_.protocol) && (!scope.networks?.length || scope.networks.includes(place_.network)) && (asset === null || registeredAsset(id) === asset); });
  if (named_ && (provided || matching.length > 1)) return { ...asked, scope: { ...part, ...asset ? { assets: [asset] } : {} }, ids: context.ids };
  return matching.length === 1 && (context.last || named_) ? { ...asked, scope: part, ids: matching } : null;
}

const OPENS = /^(?:and|e|y|ok|okay|also|tambem|now|agora|what about|how about|e quanto|then|entao|(?:show|mostra|mostre|muestra)(?: me)? (?:only|just|so|somente|apenas|solo)|only|just|so|somente|apenas|solo)(?![a-z])/;
const FRAGMENT = w('on|in|at|for|the|na|no|em|en|para|de|da|do|a|o|os|as|only|just|so|somente|apenas|and|e|y|ones?|markets?|mercados?');
/** A question about the list just shown; undefined when the words are not about it, and null when they are but no answer of this reader's is one. */
function following(raw: string, text: string, context: YieldContext, rows: number | null): YieldIntent | null | undefined {
  const { scope, unread, named } = partsIn(raw, text), part = namedPart(scope), found = pointedAt(text, context), pointed = context.last === true && POINTED.test(text), them = THEM.test(text), size = context.ids.length;
  if (strange(found.rest, named)) return undefined;
  const period = periodIn(text), compare = w('compar\\w*|vs|versus|lado a lado|side by side|differences?|diferencas?').test(text) || COMPARE.test(text) && found.ids.length > 1;
  const history = HISTORY.test(found.rest) && !RANKED.test(text) || period.stated && (context.ask === 'HISTORY' || pointed || found.ids.length > 0), past = { days: period.days, ...period.cut ? { cut: period.cut } : {} };
  // "Compare the top 3" counts from the start of the list; "the top 3 for USDT" is a question of its own.
  const counted = rows !== null && compare && !filled(scope) && !found.ids.length ? rows : null;
  if (rows !== null && counted === null) return undefined;
  if (counted !== null && counted > size) return { kind: 'NOT_LISTED', position: counted, size };
  if (found.beyond !== null) return context.last || SHOW.test(text) || history || compare ? { kind: 'NOT_LISTED', position: found.beyond, size } : undefined;
  const single = pointedOne(context), at = found.ids.length === 1 && !found.many ? found.ids[0]! : null, meant = counted !== null ? context.ids.slice(0, counted) : found.ids.length ? found.ids : them || compare && !filled(scope) ? context.ids : pointed && single ? [single] : null;
  const asked = topical(text, scope) || SHOW.test(text) || context.last === true, charted = w('histor\\w*|charts?|graficos?').test(text);
  if (compare && !charted && meant && meant.length > 1) return { kind: 'COMPARE', scope: found.ids.length ? part : {}, ids: meant.slice(0, COMPARED_MAX) };
  // "Compare the first with Morpho": two readings in one, which only a model puts together.
  if (compare && at && filled(part)) return null;
  if (history && (meant || pointed || context.last && !filled(scope))) {
    if (!asked && !pointed && !meant) return undefined;
    if (at) return { kind: 'HISTORY', ...placedIn(context, at, part), ...past };
    if (filled(part) && !found.many && size) return { kind: 'HISTORY', ...single ? placedIn(context, single, part, 'near') : { scope: part, ids: context.ids }, ...past };
    return single && !found.many ? { kind: 'HISTORY', scope: {}, ids: [single], ...past } : { kind: 'WHICH', ask: 'HISTORY' };
  }
  // "The second", in answer to "which market's history?".
  if (at && context.last && context.ask === 'HISTORY' && context.days && !SHOW.test(found.rest)) return { kind: 'HISTORY', ...placedIn(context, at, part), days: context.days };
  if (at && asked) return { kind: 'INSPECT', ...placedIn(context, at, part) };
  if (pointed && SHOW.test(text)) return filled(part) && size ? { kind: 'INSPECT', ...single ? placedIn(context, single, part, 'near') : { scope: part, ids: context.ids } } : single ? { kind: 'INSPECT', scope: {}, ids: [single] } : { kind: 'WHICH', ask: 'INSPECT' };
  // "And on Solana?", "e em USDT?", "só na Base": the same question of another part. Only right after it was answered.
  const fragment = filled(scope) && text.split(' ').length <= 6 && text.split(' ').every(item => FRAGMENT.test(item) || named.has(item) || SYMBOL_WORDS.has(item) || filled(partsIn(item, item).scope) || Boolean(partsIn(item, item).unread));
  if (!context.last || !(OPENS.test(text) || fragment) || w('what (?:is|are|do|does|did)|(?<!e )(?:o|a) que|quem|who|how(?! about)|como').test(text) && !topical(text, scope)) return undefined;
  // "Vaults for USDC on Base" says everything itself: it is no part of the question before it.
  const whole = OPENS.test(text) ? null : standing(raw, text);
  if (whole) return whole;
  if (unread && !scope.networks?.length) return { kind: 'UNREAD', network: unread };
  if (!filled(scope) && !scope.sort) return undefined;
  const merged: YieldScope = { ...context.scope, ...scope }, ours = context.key !== undefined && !scope.assets?.length && context.scope.assets?.length ? { ours: true as const } : {};
  return context.ask === 'HOLDINGS' ? { kind: 'HOLDINGS', scope: merged } : HISTORY.test(text) && period.stated ? { kind: 'HISTORY', scope: merged, ...past, ...ours } : { kind: 'DISCOVER', scope: merged, ...ours };
}
export const COMPARED_MAX = 4;
/** The words of this subject people mistype most. A word it knows, or any short one, is never taken for a slip. */
const OFTEN_MISTYPED = ['yield', 'yields', 'rendimento', 'rendimentos', 'arbitrum', 'ethereum', 'solana', 'kamino', 'jupiter', 'lending', 'staking', 'interest', 'history', 'historico', 'compare', 'comparar', 'stablecoins', 'protocols', 'mercados', 'markets', 'segundo', 'primeiro', 'second'];
const spelledOut = (text: string): string => text.split(' ').map(item => item.length < 5 || PLAIN_WORDS.has(item) || EXTRA.has(item) || SYMBOL_WORDS.has(item) || SUBJECT.some(pattern => item.replace(pattern, '') === '') ? item
  : OFTEN_MISTYPED.find(known => known[0] === item[0] && wordEdits(item, known, 1) <= 1) ?? item).join(' ');

/** The button under a market and its Portuguese form, exactly as FloFi writes them: the market they name, or null. */
export function depositRequested(raw: string): { readonly asset: string; readonly protocol: 'Aave V3' | 'Kamino Lend' | 'Jupiter Lend'; readonly network: string } | null {
  const match = /^(?:supply|depositar) (\S{2,24}) (?:to|na|no) (aave|kamino lend|jupiter lend earn) (?:on|na rede) ([a-z ]{3,20})$/i.exec(raw.trim()), network = match && networkIdentity(YIELD_NETWORKS.find(key => networkIdentity(key)!.name.toLowerCase() === match[3]!.trim().toLowerCase()) ?? '')?.key;
  return match && network ? { asset: match[1]!, protocol: ({ aave: 'Aave V3', 'kamino lend': 'Kamino Lend', 'jupiter lend earn': 'Jupiter Lend' } as const)[match[2]!.toLowerCase() as 'aave'], network } : null;
}
/**
 * The person's question about where funds can earn, or null when the message is anything else. `context`: the markets this conversation showed last. Absent (nothing was shown, or FloFi waits
 * for an answer of its own), only a question that stands on its own is one.
 */
export function yieldIntent(raw: string, context: YieldContext | null = null): YieldIntent | null {
  const written = spelledOut(normalizedQuestion(raw)), { text, rows } = countedIn(written);
  if (anotherReader(raw, text)) return null;
  const placed = deposit(raw, written, context);
  if (placed) return placed;
  const own = context && !BARE_AMOUNT.test(text) ? following(raw, text, context, rows) : undefined;
  return own !== undefined ? own : standing(raw, text, rows);
}

const PORTUGUESE = w('onde|qual|quais|melhor(?:es)?|maior(?:es)?|menor(?:es)?|rende\\w*|render|rendimentos?|juros|historico|primeir[oa]s?|segund[oa]s?|terceir[oa]s?|ultim[oa]s?|meus?|minhas?|taxas?|quanto|deposit(?:a|e|ar)|coloc(?:a|ar)|coloque|aplic(?:a|ar)|fale|fala|mostr[ae]|dos|das|os|as|na|nas|nos|em|entre|para|pra|esse|essa|desse|dessa|dias|emprestimos?|tem|sao|mais'),
  ENGLISH = w('where|which|what|how|best|highest|higher|yields?|rates?|history|first|second|third|last|the|my|show|tell|about|deposit|supply|put|earn(?:ing)?|earns?|and|on|in|of|for|markets?|between|days|idle|them|this|that|is|are|more|than');
/** The language of a question too short or too full of names for the chat's own reading of it ("compare os dois primeiros", "best USDC APY"); null when the words belong to neither, or to both. */
export function yieldLanguage(raw: string): 'EN' | 'PT' | null {
  const text = normalizedQuestion(raw), count = (pattern: RegExp) => [...text.matchAll(everywhere(pattern))].length, portuguese = count(PORTUGUESE), english = count(ENGLISH);
  return portuguese > english ? 'PT' : english > portuguese ? 'EN' : null;
}

// ── The closed forms ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const SYMBOL = /^[A-Z][A-Z0-9.]{0,11}$/, CATEGORIES: readonly YieldCategory[] = ['LENDING', 'LIQUIDITY', 'STAKING', 'VAULT', 'OTHER'];
const listOf = (value: unknown): readonly unknown[] => Array.isArray(value) ? value.slice(0, 12) : [];
/** A scope read back from outside this module (a model's tool call, a stored message): its closed fields, each checked; the rest is left out and nothing sent is echoed. */
export function yieldScopeOf(value: unknown): YieldScope {
  if (!record(value)) return {};
  const assets = [...new Set(listOf(value.assets).flatMap(item => typeof item === 'string' && (SYMBOL.test(item.trim().replace(/^\$/, '').toUpperCase())) ? [item.trim().replace(/^\$/, '').toUpperCase()] : []))].slice(0, ASSETS_MAX);
  const networks = YIELD_NETWORKS.filter(key => listOf(value.networks).includes(key)), names = (field: unknown) => YIELD_PROTOCOLS.filter(name => listOf(field).includes(name)), protocols = names(value.protocols), held = names(value.held);
  const categories = CATEGORIES.filter(category => listOf(value.categories).includes(category));
  return { ...assets.length ? { assets } : {}, ...networks.length ? { networks } : {}, ...protocols.length ? { protocols } : {}, ...categories.length ? { categories } : {}, ...value.executable === true ? { executable: true as const } : {}, ...value.sort === 'TVL' ? { sort: 'TVL' as const } : {},
    ...held.length ? { held } : {}, ...value.idle === true ? { idle: true as const } : {} };
}
/** The list a stored message keeps, checked again: ids in the shape FloFi gives them, one it registers when it is its own. Null when nothing of it can be referred to. */
export function yieldContextOf(value: unknown): YieldContext | null {
  if (!record(value) || !Array.isArray(value.ids) || value.ids.length > LISTED_MAX || !['DISCOVER', 'COMPARE', 'INSPECT', 'HISTORY', 'HOLDINGS'].includes(String(value.ask))) return null;
  const ids = value.ids as readonly unknown[];
  // One id that does not read as one, and every number after it would mean another market.
  if (!ids.every((id): id is string => typeof id === 'string' && knownYieldMarketId(id))) return null;
  const days = typeof value.days === 'number' && Number.isInteger(value.days) && value.days >= 7 && value.days <= 365 ? value.days : undefined, key = typeof value.key === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value.key) ? value.key : undefined;
  if (value.ask === 'HOLDINGS' && key === undefined) return null;
  const focus = knownYieldMarketId(value.focus) ? value.focus as string : undefined;
  return { ids, ...focus ? { focus } : {}, ask: value.ask as YieldContext['ask'], scope: yieldScopeOf(value.scope), ...days ? { days } : {}, ...value.last === true ? { last: true as const } : {}, ...key ? { key } : {} };
}

// ── The read ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One public read of the markets. It never says whose question it serves: what a person holds is compared where they are, with every registered market (`HOLDINGS`), so no request names it. */
export type YieldRead = { readonly kind: 'MARKETS'; readonly queries: readonly YieldQuery[]; /** The smallest market listed beside FloFi's own. */ readonly floorUsd?: string; readonly sort?: 'TVL'; readonly limit: number;
    /** The queries are the sides of a comparison: each gives its first rows in turn, so one with many markets never hides another. */ readonly each?: true }
  | { readonly kind: 'IDS'; readonly ids: readonly string[] } | { readonly kind: 'HISTORY'; readonly id: string; readonly days: number } | { readonly kind: 'HOLDINGS' };
export type YieldAnswer = { readonly markets: YieldMarketsResult; readonly history?: YieldHistoryResult };
/** What was read for one message, each answer under the read that asked for it. A read that failed keeps its closed code. */
export type YieldFacts = readonly { readonly key: string; readonly answer?: YieldAnswer; readonly code?: string }[];
/** A list, then the market it leaves, then its history: the most one message asks for. */
export const YIELD_READS_PER_TURN = 3;
export const yieldReadKey = (read: YieldRead): string => JSON.stringify(read);
export const readOf = (facts: YieldFacts | undefined, read: YieldRead): YieldFacts[number] | null => facts?.find(item => item.key === yieldReadKey(read)) ?? null;
/**
 * The assets a lending market takes for one that has none of its own: nobody lends native ETH or Bitcoin there, and the wrapped token is another asset. The answer says so.
 */
export const TAKEN_AS: Readonly<Record<string, readonly string[]>> = Object.freeze({ ETH: ['ETH', 'WETH'], BTC: ['WBTC', 'cbBTC', 'tBTC'] });
/** Below this, a market the provider lists is left out unless it is one FloFi reads itself: with so little in it a rate says nothing. */
export const YIELD_FLOOR_USD = '1000000';
const OWN_PROTOCOLS = ['aave-v3', 'kamino-lend', 'jupiter-lend'] as const;
/** The read behind a list. Pools of two assets are left out unless they were asked for: they are another kind of thing, and their rates would crowd out every other. */
export function marketsRead(scope: YieldScope, limit: number): YieldRead {
  // A protocol that is named is listed whole: "Morpho vaults" and "Aave pools" are what people call lending markets there, and a filter by that word would find none.
  const kinds = scope.protocols?.length ? !scope.categories?.length || scope.categories.includes('LIQUIDITY') ? CATEGORIES : SINGLE_ASSET : scope.categories?.length ? scope.categories : SINGLE_ASSET;
  const base: Omit<YieldQuery, 'asset'> = { ...scope.networks?.length ? { networks: scope.networks } : {}, ...scope.protocols?.length ? { protocols: protocolIds(scope.protocols) } : {}, categories: kinds, ...scope.executable ? { executableOnly: true } : {} };
  const queries = (scope.assets ?? []).flatMap((symbol): YieldQuery[] => symbol === STABLECOINS ? [{ ...base, stablecoinsOnly: true }] : (TAKEN_AS[symbol] ?? [symbol]).map(taken => ({ ...base, asset: { network: null, address: null, symbol: taken } })));
  return { kind: 'MARKETS', queries: (queries.length ? queries : [base]).slice(0, QUERIES_MAX), floorUsd: YIELD_FLOOR_USD, ...scope.sort ? { sort: scope.sort } : {}, limit };
}
const QUERIES_MAX = 12, IDS_MAX = 20, SINGLE_ASSET: readonly YieldCategory[] = CATEGORIES.filter(category => category !== 'LIQUIDITY');
/**
 * The read behind "Aave or Morpho?": one query for each protocol and asset, so a protocol is said to have no market only when its own query found none. `whole`: every one of them fits the
 * read; when they do not, nothing is said of what is missing.
 */
export function comparisonRead(scope: YieldScope): { readonly read: YieldRead; readonly whole: boolean } {
  const names = scope.protocols ?? [], sides = names.map(name => (marketsRead({ ...scope, protocols: [name] }, 1) as Extract<YieldRead, { kind: 'MARKETS' }>).queries), queries = sides.flat();
  // Round by round, so that a cut takes the last asset of every side and never a side.
  const rounds = sides.length ? sides[0]!.flatMap((_, index) => sides.flatMap(side => side[index] ?? [])) : queries;
  return { read: { kind: 'MARKETS', queries: rounds.slice(0, QUERIES_MAX), floorUsd: YIELD_FLOOR_USD, ...scope.sort ? { sort: scope.sort } : {}, limit: Math.max(COMPARED_MAX, Math.min(names.length, YIELD_LIMITS.max)), each: true }, whole: queries.length <= QUERIES_MAX };
}
/** A read as a server takes it from a browser: every field checked and bounded, or null. */
export function yieldReadOf(value: unknown): YieldRead | null {
  if (!record(value)) return null;
  const only = (...keys: readonly string[]) => Object.keys(value).every(key => key === 'kind' || keys.includes(key));
  if (value.kind === 'HOLDINGS') return only() ? { kind: 'HOLDINGS' } : null;
  if (value.kind === 'IDS') return only('ids') && Array.isArray(value.ids) && value.ids.length > 0 && value.ids.length <= IDS_MAX && value.ids.every(knownYieldMarketId) ? { kind: 'IDS', ids: value.ids as string[] } : null;
  if (value.kind === 'HISTORY') return only('id', 'days') && knownYieldMarketId(value.id) && typeof value.days === 'number' && Number.isInteger(value.days) && value.days >= 1 && value.days <= HISTORY_POINTS_MAX ? { kind: 'HISTORY', id: value.id as string, days: value.days } : null;
  if (value.kind !== 'MARKETS' || !only('queries', 'floorUsd', 'sort', 'limit', 'each') || value.each !== undefined && value.each !== true || !Array.isArray(value.queries) || !value.queries.length || value.queries.length > QUERIES_MAX || !(typeof value.limit === 'number' && Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= YIELD_LIMITS.max)
    || value.sort !== undefined && value.sort !== 'TVL' || value.floorUsd !== undefined && !(typeof value.floorUsd === 'string' && /^(?:0|[1-9][0-9]{0,14})$/.test(value.floorUsd))) return null;
  const queries = value.queries.map(queryOf);
  return queries.every(query => query !== null) ? { kind: 'MARKETS', queries, ...value.floorUsd !== undefined ? { floorUsd: value.floorUsd } : {}, ...value.sort ? { sort: 'TVL' as const } : {}, limit: value.limit, ...value.each ? { each: true as const } : {} } : null;
}
function queryOf(value: unknown): YieldQuery | null {
  if (!record(value) || Object.keys(value).some(key => !['asset', 'networks', 'protocols', 'categories', 'stablecoinsOnly', 'executableOnly'].includes(key))) return null;
  const every = (field: unknown, max: number, check: (item: unknown) => boolean) => field === undefined || Array.isArray(field) && field.length > 0 && field.length <= max && field.every(check), asset = value.asset;
  if (!every(value.networks, 8, item => (YIELD_NETWORKS as readonly unknown[]).includes(item)) || !every(value.protocols, 12, item => typeof item === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(item)) || !every(value.categories, 5, item => (CATEGORIES as readonly unknown[]).includes(item))
    || value.stablecoinsOnly !== undefined && value.stablecoinsOnly !== true || value.executableOnly !== undefined && value.executableOnly !== true) return null;
  if (asset !== undefined && !(record(asset) && asset.network === null && asset.address === null && typeof asset.symbol === 'string' && /^[A-Za-z][A-Za-z0-9.]{0,15}$/.test(asset.symbol) && Object.keys(asset).length === 3)) return null;
  return value as YieldQuery;
}
const statuses = (results: readonly YieldMarketsResult[]): readonly YieldSourceStatus[] => {
  // The same sources answered each query from one cache; a part only one of them covers is kept, and the worst status of a source is the status of the whole.
  const rank = { OK: 0, DISABLED: 0, STALE: 1, PARTIAL: 2, UNAVAILABLE: 3 } as const, bySource = new Map<string, YieldSourceStatus>();
  for (const status of results.flatMap(result => result.sources)) {
    const held = bySource.get(status.source), parts = [...held?.parts ?? [], ...status.parts ?? []].filter((part, index, all) => all.findIndex(other => other.protocol === part.protocol && other.network === part.network) === index);
    bySource.set(status.source, { ...!held || rank[status.status] > rank[held.status] ? status : held, ...parts.length ? { parts } : {} });
  }
  return [...bySource.values()];
};
/** Answers a read from the one yield port every surface shares. It throws only when the port does, which it is written never to. */
export async function answerYieldRead(port: YieldReadPort, read: YieldRead): Promise<YieldAnswer> {
  if (read.kind === 'HOLDINGS') return { markets: await port.byId(registeredLendingIds()) };
  if (read.kind === 'IDS') return { markets: await port.byId(read.ids) };
  if (read.kind === 'HISTORY') { const [markets, history] = await Promise.all([port.byId([read.id]), port.history(read.id, read.days)]); return { markets, history }; }
  const sort: 'APY' | 'TVL' = read.sort ?? 'APY', asked = await Promise.all(read.queries.map(async query => {
    const wide = { ...query, sort, limit: YIELD_LIMITS.max, ...read.floorUsd ? { minTvlUsd: read.floorUsd } : {} }, own = OWN_PROTOCOLS.filter(protocol => !query.protocols?.length || query.protocols.includes(protocol));
    // FloFi's own markets are listed whatever their size, or when their size is not known.
    const whole = read.floorUsd && own.length ? port.markets({ ...query, sort, limit: YIELD_LIMITS.max, protocols: own }) : null;
    return Promise.all(whole && own.length === query.protocols?.length ? [whole] : [port.markets(wide), ...whole ? [whole] : []]);
  }));
  const found = new Map<string, YieldMarket>(asked.flat().flatMap(result => result.markets).map(market => [market.id, market]));
  // What a query matched beyond the rows it returned is counted once, by the query that covers the most; the sides of a comparison are apart, so each counts.
  const beyond = asked.map(results => results.reduce((most, result) => Math.max(most, result.total - result.markets.length), 0)), hidden = read.each ? beyond.reduce((total, rows) => total + rows, 0) : Math.max(0, ...beyond);
  const shown = read.each ? inTurn(read.queries, asked.map(results => results.flatMap(result => result.markets)), sort, read.limit) : [...found.values()];
  return { markets: { markets: selectYieldMarkets(shown, { sort, limit: read.limit }).markets, total: found.size + hidden, sources: statuses(asked.flat()), observedAt: asked[0]![0]!.observedAt } };
}
/** The first market of each side of a comparison, then the second of each, until there are enough. */
function inTurn(queries: readonly YieldQuery[], found: readonly (readonly YieldMarket[])[], sort: 'APY' | 'TVL', limit: number): readonly YieldMarket[] {
  const sides = new Map<string, Map<string, YieldMarket>>(), taken = new Map<string, YieldMarket>();
  queries.forEach((query, index) => { const name = (query.protocols ?? []).join(), side = sides.get(name) ?? new Map<string, YieldMarket>(); for (const market of found[index]!) side.set(market.id, market); sides.set(name, side); });
  const ordered = [...sides.values()].map(side => selectYieldMarkets([...side.values()], { sort, limit: YIELD_LIMITS.max }).markets);
  for (let place = 0; taken.size < limit && ordered.some(side => side.length > place); place++) for (const side of ordered) { const market = side[place]; if (market && taken.size < limit) taken.set(market.id, market); }
  return [...taken.values()];
}
/** The network and protocol an id names by itself, for the ones FloFi registers; null for a provider's. */
export function placeOf(id: string): { readonly protocol: string; readonly network: string } | null {
  const ref = parseYieldMarketId(id);
  return ref?.kind === 'AAVE' ? { protocol: 'aave-v3', network: ref.network } : ref?.kind === 'SOLANA_LENDING' ? { protocol: ref.marketId.startsWith('kamino') ? 'kamino-lend' : 'jupiter-lend', network: 'solana' } : null;
}
/** Whether a market is in the part asked about: for "the Aave one" of a list, and for a protocol named beside an asset. */
export function inScope(market: YieldMarket, scope: YieldScope): boolean {
  const symbols = (scope.assets ?? []).flatMap(symbol => TAKEN_AS[symbol] ?? [symbol]).map(symbol => symbol.toUpperCase());
  return (!scope.protocols?.length || protocolIds(scope.protocols).includes(market.protocol)) && (!scope.networks?.length || scope.networks.includes(market.network))
    && (!symbols.length || symbols.includes(STABLECOINS) && market.stablecoin === true || market.tokens.some(token => (token.verified || token.address === null) && token.symbol !== null && symbols.includes(token.symbol.toUpperCase())));
}
/**
 * The one market of the list that a place and the words beside it both mean (`YieldPlaceInList`), read now. `OTHER`: the market at that place is not the one the words name. `SEVERAL`: more than
 * one fits, as in "the second Aave one", where the second of the list is one of several Aave markets and may not be the second of those. Neither is ever chosen for the person.
 */
export type YieldMeant = { readonly kind: 'ONE' | 'OTHER'; readonly market: YieldMarket } | { readonly kind: 'SEVERAL'; readonly markets: readonly YieldMarket[] } | { readonly kind: 'NONE' | 'UNREAD' };
export function marketMeant(place: YieldPlaceInList & { readonly scope: YieldScope }, read: readonly YieldMarket[]): YieldMeant {
  const ids = place.ids ?? [], of = (id: string | undefined) => read.find(market => market.id === id), part = [...new Set(ids)].flatMap(id => { const market = of(id); return market && inScope(market, place.scope) ? [market] : []; });
  if (place.at !== undefined) {
    const market = of(place.at);
    if (!market) return { kind: 'UNREAD' };
    if (!part.includes(market)) return { kind: 'OTHER', market };
    const counted = part[ids.indexOf(place.at)];
    return counted && counted !== market ? { kind: 'SEVERAL', markets: part } : { kind: 'ONE', market };
  }
  const near = part.find(market => market.id === place.near), [only] = part;
  return near ?? (part.length === 1 && only) ? { kind: 'ONE', market: (near ?? only)! } : part.length ? { kind: 'SEVERAL', markets: part } : { kind: ids.some(id => of(id)) ? 'NONE' : 'UNREAD' };
}
/**
 * The protocols that were named and have no market among these. One whose markets could not all be read is not among them: that it has none is not known, and the answer already says what
 * was not read.
 */
export function protocolsWithout(scope: YieldScope, { markets, sources }: YieldMarketsResult): readonly string[] {
  const unread = new Set(sources.flatMap(source => source.parts ?? []).filter(part => part.status === 'PARTIAL' || part.status === 'UNAVAILABLE').map(part => part.protocol)), listed = !sources.some(source => source.source === 'DEFILLAMA' && source.status === 'UNAVAILABLE');
  return (scope.protocols ?? []).filter(name => { const ids = protocolIds([name]); return !markets.some(market => ids.includes(market.protocol)) && !ids.some(id => unread.has(id)) && (listed || ids.some(id => (OWN_PROTOCOLS as readonly string[]).includes(id))); });
}
/** Whether a protocol's markets are FloFi's own reading, which leaves none out for its size. */
export const readByFloFi = (name: string): boolean => protocolIds([name]).some(id => (OWN_PROTOCOLS as readonly string[]).includes(id));
/** The names a position's protocol goes by in the portfolio ("Aave V3") are the ones the scope holds. */
export const heldProtocolIds = (scope: YieldScope): readonly string[] => protocolIds(scope.held ?? []);
export const intoProtocolIds = (scope: YieldScope): readonly string[] => protocolIds(scope.protocols ?? []);
