// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006: Portfolio Intelligence in the V2 chat, deterministically (as CG-004 Market Intelligence): FloFi itself answers questions about the
 * connected wallets' portfolios — its value, allocation and concentration, price moves of its holdings, an estimated value change over a period,
 * CoinGecko's PnL — from a read the surface makes on request (`CopilotMarketRead` `PORTFOLIO`, through `app/portfolio-intelligence-action.ts`). A model
 * never reads these answers; the transcript keeps a content-free summary.
 *
 * - Words, English and Portuguese: "analyze my Solana portfolio", "what is my portfolio worth?", "which assets represent most of my portfolio?",
 *   "which of my holdings increased in price today?", "my portfolio performance over the last seven days", "analise minha carteira", "qual foi o
 *   desempenho dos meus ativos hoje?". A request to act on funds is never read here (its routing is unchanged), and nothing here proposes one.
 * - Identity: the numbered holdings become the conversation's list by network and exact contract/mint (native SOL at the wrapped SOL mint, which FloFi's swaps read as SOL),
 *   so "research the 2nd" (CG-004) or "sell 100 of the 3rd" (CG-005) refer to exactly these mints. The list belongs to the wallet it was read for.
 * - Kept apart, and said so: current value; price moves (CoinGecko's); the estimated change of the current balances' value (price effect only, not
 *   profit); CoinGecko's realized / unrealized PnL. FloFi holds no past balances, so it never states an actual return.
 *
 * Pure: no network, wallet, clock or model. Copy is English with its Portuguese in `i18n/pt-portfolio-intelligence-chat.ts` (`translate`).
 */
import { SOLANA_MAINNET_CHAIN as SOLANA, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { NETWORKS, networkIdentity, networkOfCopilot } from './network-registry';
import { onchainNetwork } from './onchain-market';
import { translate } from '../i18n/translate';
import { markdownText, marketNetworksMentioned, pctText, shownInert, unavailableText, usdText, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';
import { visualFence, visualLabel, type Visual, type VisualFigure } from './copilot-visuals';
import { PORTFOLIO_HISTORY_ASSETS, PORTFOLIO_MAX_DAYS, signedCents, type PortfolioScope, type PortfolioAnalysis, type PortfolioAsset, type PortfolioPnl } from './portfolio-intelligence';
import { formatAllocationShare, formatObservedAt, formatTokenAmount, formatUsdValue, normalizeEvmAddress, shortAddress } from './wallet-portfolio';

type Language = 'EN' | 'PT';
const WSOL = SOLANA_MAINNET_TOKENS.SOL.mint;

// ---------------------------------------------------------------------------------------------------------------- contracts
export type PortfolioAsk = 'OVERVIEW' | 'VALUE' | 'ALLOCATION' | 'MOVERS' | 'PERFORMANCE' | 'PNL';
/** What the chat shows of an analysis: the server's analysis as it is. */
export type PortfolioView = { readonly kind: 'OK' | 'PARTIAL'; readonly analysis: PortfolioAnalysis };
/** One portfolio read of this message: for this owner and period, the analysis or the closed code of why there is none. */
export type PortfolioFact = { readonly key: string; readonly owner: string; readonly days: number; readonly view?: PortfolioView; readonly unavailable?: string };
export const portfolioKey = (owner: string, days: number, scope?: PortfolioScope): string =>
  scope ? JSON.stringify([owner, days, scope.chains, scope.solana]) : `${owner}|${days}`;
/** What the conversation keeps of the last portfolio answer (with the list in `MarketContext.list`): whose wallet, which question, which period. */
export type PortfolioContext = { readonly scope?: PortfolioScope; readonly owner: string; readonly ask: PortfolioAsk; readonly days: number };
export type PortfolioTurn =
  | { readonly kind: 'ANALYZE'; readonly chains?: readonly string[]; readonly ask: PortfolioAsk; readonly days: number }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NETWORK' | 'PERIOD' };
/** Holdings shown with a number (and kept as the list follow-ups refer to). */
export const PORTFOLIO_LISTED = 15;

// ---------------------------------------------------------------------------------------------------------------- words
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
const MINE = word(String.raw`my\s+(?:[\p{L}]+\s+){0,4}(?:portfolio|wallet|holdings?|assets|tokens|coins|cryptos?|bag|investments?)|what\s+(?:do\s+)?i\s+(?:hold|own)|`
  + String.raw`(?:minha|meu|meus|minhas)\s+(?:(?:solana\s+)?(?:carteira|portf[óo]lio)|ativos|tokens|moedas|criptos?|criptomoedas|investimentos|holdings?)|o\s+que\s+eu\s+tenho`);
const ASKS: readonly (readonly [PortfolioAsk, RegExp])[] = [
  ['PNL', word(String.raw`pnl|p\s*&\s*l|profits?|losses|lucros?|preju[íi]zos?|ganhos|perdas|(?:un)?realized|(?:n[ãa]o\s+)?realizad[oa]s?`)],
  ['MOVERS', word(String.raw`increas(?:e|ed|ing)|went\s+up|go(?:ne)?\s+up|rose|risen|gain(?:ed|ers?)|pump(?:ed)?|decreas(?:e|ed|ing)|went\s+down|fell|fallen|dropp?ed|losers?|movers?|`
    + String.raw`subi(?:u|ram|ndo)|valoriza(?:ram|ou|ndo)|ca[íi](?:u|ram|ndo)|desvaloriza(?:ram|ou|ndo)`)],
  ['PERFORMANCE', word(String.raw`perform(?:ance|ed)?|returns?|desempenho|rendimento|rentabilidade|how\s+(?:did|has|have)|como\s+(?:foi|foram|se\s+sa[íi]ram?|est[áa]\s+indo)|evolu[çc][ãa]o`)],
  ['ALLOCATION', word(String.raw`allocat\w*|represent\w*|most\s+of|majority|largest|biggest|concentrat\w*|breakdown|distribut\w*|composition|weights?|`
    + String.raw`aloca\w*|representa\w*|maior(?:es)?\s+(?:parte|fatia|posi[çc][ãa]o|ativos?)|maiores|concentra\w*|distribui\w*|composi[çc][ãa]o|divis[ãa]o|peso`)],
  ['VALUE', word(String.raw`worth|valu(?:e|ed|ation)|total|how\s+much|balance|quanto\s+(?:vale|valem|tenho|d[áa])|valor|vale|saldo`)],
  ['OVERVIEW', word(String.raw`analy[sz](?:e|is)|overview|summary|summari[sz]e|review|look\s+at|check|show|analis(?:e|a|ar)|an[áa]lise|resumo|resum(?:a|ir)|vis[ãa]o\s+geral|mostr(?:e|a|ar)|veja|como\s+est[áa]|how(?:\s+is|\s+are|['’]s)\s+[^?.!]{0,40}?(?:doing|going|looking|performing)|what\s+(?:do\s+)?i\s+(?:hold|own)`)],
];
// Requests to act on funds keep their routing (CG-005 and FloFi's authoring), as in Market Intelligence.
const EXECUTION = word(String.raw`swap|buy|sell|trade|bridge|send|transfer|supply|borrow|lend|stake|deposit|withdraw|repay|rebalance|compr(?:a|ar|e)|vend(?:a|er|e)|troc(?:a|ar|que)|`
  + String.raw`envi(?:a|ar|e)|transfer(?:ir|e)|deposit(?:a|ar|e)|sac(?:a|ar|que)|aplic(?:a|ar|que)|invist(?:a|o)|investir|rebalance(?:ar|ie)`);
// The wallet itself (connecting, switching, its address or keys) is not a portfolio question.
const WALLET_ITSELF = word(String.raw`(?:dis)?connect\w*|(?:des)?conect\w*|link(?:ed)?|vincul\w*|switch|address|endere[çc]o|seed|private\s+key|chave|log(?:ged)?\s*in|login`);
// Portuguese words of these questions that the chat's language reading does not list ("Analise minha carteira Solana").
const PT_CUES = word(String.raw`minha|meu|meus|minhas|carteira|ativos|desempenho|analise|quanto|quais|qual|hoje|[úu]ltim[oa]s|dias|subiram|lucro|rendimento|deles|e\s+n[oa]s`);
const EN_CUES = word(String.raw`my|the|what|which|how|of|over|today|and|did|is`);
/** Portuguese when these words say so and no English function word does; else null (the conversation's language stands). */
export const portfolioRequestLanguage = (text: string): Language | null => PT_CUES.test(text) && !EN_CUES.test(text) ? 'PT' : null;
const EVM_CHAINS = NETWORKS.filter(n => n.chain !== SOLANA && onchainNetwork(n.chain)).map(n => n.chain);
const OTHER_NETWORK = word(String.raw`optimism|polygon|bsc|bnb\s+chain|avalanche|bitcoin|devnet|sepolia|testnet|sui|tron|zksync|linea|scroll`);
// A follow-up about the portfolio FloFi just analyzed ("and over 30 days?", "quais deles subiram?"), never one naming a position or a mint.
// It opens with "and" / "e" / "what about", or points back at the holdings ("which of them", "quais deles"); other short questions keep their routing.
const FOLLOW = /^\s*(?:and|e|what\s+about|how\s+about|e\s+quanto)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:them|those|deles|delas|desses|dessas|destes|destas)(?![\p{L}\p{N}])/iu;
const POSITIONAL = word(String.raw`first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)|primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|quint[oa]|#\s*\d+|n[úu]mero\s+\d+|token\s+\d+`);
const MINT = /(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/;
const NUMBER_WORDS: Readonly<Record<string, number>> = { 'one': 1, 'um': 1, 'uma': 1, 'two': 2, 'dois': 2, 'duas': 2, 'three': 3, 'tr\u00eas': 3, 'tres': 3,
  'five': 5, 'cinco': 5, 'seven': 7, 'sete': 7, 'ten': 10, 'dez': 10, 'fourteen': 14, 'quatorze': 14, 'catorze': 14, 'fifteen': 15, 'quinze': 15, 'thirty': 30, 'trinta': 30 };
const numberOf = (written: string): number | null => /^\d+$/.test(written) ? Number(written) : NUMBER_WORDS[written.toLowerCase()] ?? null;
/** The period the words name, in days (1 = the past 24 hours); 'TOO_LONG' past what FloFi reads; null when none is named. */
export function periodWritten(text: string): number | 'TOO_LONG' | null {
  let found: number | null = null;
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])(\d{1,4}|\p{L}+)\s*-?\s*(?:days?|dias?)(?![\p{L}])|(?<![\p{L}\p{N}])(\d{1,4})\s*d(?![\p{L}\p{N}])/giu)) {
    found = numberOf((match[1] ?? match[2])!);
    if (found !== null) break;
  }
  if (found === null) {
    const weeks = /(?<![\p{L}\p{N}])(?:(\d{1,2}|\p{L}+)\s+)?(?:weeks?|semanas?)(?![\p{L}])/iu.exec(text);
    if (weeks) found = (weeks[1] ? numberOf(weeks[1]) ?? 1 : 1) * 7;
  }
  found ??= word(String.raw`months?|m[êe]s(?:es)?`).test(text) ? 30
    : word(String.raw`today|hoje|24\s*h(?:ours?|oras)?|past\s+day|last\s+day|[úu]ltimo\s+dia|daily|di[áa]ri[oa]`).test(text) ? 1 : null;
  if (found === null) return word(String.raw`years?|anos?|quarters?|trimestres?|all[\s-]+time|desde\s+sempre|ytd`).test(text) ? 'TOO_LONG' : null;
  return found < 1 ? null : found > PORTFOLIO_MAX_DAYS ? 'TOO_LONG' : found;
}

/**
 * A portfolio question FloFi answers itself, one it cannot serve (another network, a longer period), or null (not about the user's own portfolio:
 * the message keeps its current routing). `context`: the conversation's last market context, whose `portfolio` makes "and over 30 days?" a follow-up.
 */
export function portfolioLocalTurn(text: string, context: (MarketContext & { readonly portfolio?: PortfolioContext | null }) | null): PortfolioTurn | null {
  // A lending protocol's positions keep their own answer ("what do I hold on Aave?").
  if (EXECUTION.test(text) || WALLET_ITSELF.test(text) || /(?<![\p{L}])(?:aave|kamino|jup(?:iter)?\s+lend)(?![\p{L}])/iu.test(text)) return null;
  const mine = MINE.test(text), previous = context?.portfolio ?? null, period = periodWritten(text);
  const ask = ASKS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
  const followUp = !mine && previous !== null && !POSITIONAL.test(text) && !MINT.test(text) && (ask !== null || period !== null) && FOLLOW.test(text);
  if (!mine && !followUp) return null;
  const chosen = ask ?? (followUp ? (period !== null && previous!.ask !== 'MOVERS' ? 'PERFORMANCE' : previous!.ask) : null);
  if (!chosen) return null;
  const names = marketNetworksMentioned(text).map(id => networkOfCopilot(id).chain);
  if (OTHER_NETWORK.test(text) || names.some(chain => !onchainNetwork(chain))) return { kind: 'UNSUPPORTED', reason: 'NETWORK' };
  if (period === 'TOO_LONG') return { kind: 'UNSUPPORTED', reason: 'PERIOD' };
  const days = period ?? (chosen === 'PERFORMANCE' ? 7 : 1);
  const chains = names.length ? names : word('evm').test(text) ? EVM_CHAINS
    : followUp && !word('multichain|consolidated|consolidado|consolidada').test(text) ? previous?.scope?.chains ?? [SOLANA] : null;
  return { kind: 'ANALYZE', ask: chosen, days, ...chains ? { chains } : {} };
}

// ---------------------------------------------------------------------------------------------------------------- answers
const usd = (value: string, language: Language) => formatUsdValue(value, language);
/** Signed cents ("-12.34") as "+$12.34" / "−US$ 12,34"; zero reads "$0.00". */
function signedUsd(value: string, language: Language): string {
  const cents = signedCents(value);
  if (cents === null) return translate(language, 'not stated');
  if (cents === 0n) return language === 'PT' ? 'US$ 0,00' : '$0.00';
  const abs = cents < 0n ? -cents : cents, text = usd(`${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`, language);
  return `${cents < 0n ? '−' : '+'}${text}`;
}
const signedNumberUsd = (value: number | null, language: Language) => value === null ? translate(language, 'not stated') : `${value > 0 ? '+' : ''}${usdText(value, language)}`;
const when = (iso: string | null, language: Language) => formatObservedAt(iso, language) ?? translate(language, 'not stated');
function label(asset: PortfolioAsset, language: Language): string {
  const symbol = shownInert(asset.symbol, 20) ?? translate(language, 'unnamed token'), name = shownInert(asset.name, 40);
  const title = name && name.toLowerCase() !== symbol.toLowerCase() ? `${symbol} (${name})` : symbol;
  return asset.chain === SOLANA ? title : `${title} · ${networkIdentity(asset.chain)?.name ?? asset.chain}`;
}
const identity = (asset: PortfolioAsset, language: Language) => asset.chain !== SOLANA ? asset.native ? translate(language, 'native ETH') : asset.mint! : asset.native ? translate(language, 'native SOL') : translate(language, 'mint {0}', asset.mint ?? '');
const amount = (asset: PortfolioAsset, language: Language) => asset.amount === null ? translate(language, 'balance not shown')
  : `${formatTokenAmount(asset.amount, asset.decimals, language)} ${shownInert(asset.symbol, 20) ?? ''}`.trim();
function unvaluedText(asset: PortfolioAsset, language: Language): string {
  switch (asset.unvalued) {
    case 'BALANCE_UNAVAILABLE': return translate(language, 'its balance could not be read safely ({0})', asset.unvaluedCode ?? 'UNAVAILABLE');
    case 'DISPLAY_BASIS_UNSUPPORTED': return translate(language, 'its balance follows a Token-2022 scaling or interest rule that a reference price does not describe');
    case 'PRICES_UNAVAILABLE': return translate(language, 'CoinGecko prices could not be read ({0})', asset.unvaluedCode ?? 'UNAVAILABLE');
    default: return asset.chain === SOLANA ? translate(language, 'CoinGecko states no price for this mint') : translate(language, 'CoinGecko states no price for this asset');
  }
}
const prefix = (asset: PortfolioAsset) => asset.position === null ? '·' : `${asset.position}.`;
function holdingLine(asset: PortfolioAsset, language: Language, withChange: boolean): string {
  const shownAmount = asset.tokenUnits ? translate(language, '{0} underlying shares · {1} on-chain tokens', amount(asset, language),
    formatTokenAmount(asset.tokenUnits, asset.decimals, language)) : amount(asset, language);
  const head = `${prefix(asset)} ${label(asset, language)} · ${identity(asset, language)} · ${shownAmount}`;
  if (asset.valueUsd === null) return `${head} · ${translate(language, 'not valued: {0}', unvaluedText(asset, language))}`;
  const parts = [`≈ ${usd(asset.valueUsd, language)}`, translate(language, '{0} of the valued total', formatAllocationShare(asset.perMille ?? 0, language)),
    ...withChange ? [translate(language, '24h price {0}', pctText(asset.change24h, language, true))] : []];
  return `${head} · ${parts.join(' · ')}`;
}
/** The holdings shown: the numbered ones up to PORTFOLIO_LISTED, and wrapped SOL (not numbered) wherever it falls among them. */
const shown = (analysis: PortfolioAnalysis) => analysis.assets.filter(asset => asset.position === null || asset.position <= PORTFOLIO_LISTED);
function restLine(analysis: PortfolioAnalysis, language: Language): string[] {
  const rest = analysis.assets.filter(asset => asset.position !== null && asset.position > PORTFOLIO_LISTED);
  return rest.length ? [translate(language, '…and {0} more holdings, not listed here.', String(rest.length))] : [];
}
function headline(view: PortfolioView, language: Language): string {
  const { analysis } = view, wallet = shortAddress(analysis.owner);
  if (analysis.networks) {
    const wallets = analysis.scope?.solana ? `${wallet} + ${shortAddress(analysis.scope.solana)}` : wallet;
    const networks = analysis.networks.map(n => n.name).join(' · ');
    const total = analysis.valuation.totalUsd;
    if (!total) return translate(language, '{0} · {1} · No holdings could be valued.', networks, wallets);
    return translate(language, '{0} · {1} · ≈ {2} across {3} valued holdings.', networks, wallets, usd(total, language), analysis.valuation.valued)
      + (analysis.valuation.complete ? '' : translate(language, ' (partial total)'));
  }
  if (!analysis.assets.length) return translate(language, 'Solana wallet {0} holds no SOL and no token from the verified token list.', wallet);
  if (analysis.valuation.totalUsd === null) return translate(language, 'Solana wallet {0}: none of its {1} holdings could be valued.', wallet, String(analysis.assets.length));
  return analysis.valuation.complete
    ? translate(language, 'Solana wallet {0}: ≈ {1} across {2} holdings.', wallet, usd(analysis.valuation.totalUsd, language), String(analysis.valuation.valued))
    : translate(language, 'Solana wallet {0}: ≈ {1} across the {2} holdings FloFi could value (a partial total).', wallet, usd(analysis.valuation.totalUsd, language), String(analysis.valuation.valued));
}
function coverageLines(analysis: PortfolioAnalysis, language: Language): string[] {
  const lines: string[] = [];
  if (analysis.valuation.unvalued) lines.push(translate(language, 'Holdings without a value here: {0} (each line says why), so the total is partial.', String(analysis.valuation.unvalued)));
  if (analysis.coverage.unlisted) lines.push(translate(language, 'Tokens held outside the verified token list: {0}, not identified or valued here.', String(analysis.coverage.unlisted)));
  if (analysis.networks) {
    for (const n of analysis.networks) if (n.status !== 'READ' || n.tokens !== 'ALL')
      lines.push(translate(language, '{0} balances missing or incomplete ({1}).', n.name, n.code ?? n.status));
  } else if (analysis.coverage.tokens === 'NATIVE_ONLY') lines.push(translate(language, 'Only the SOL balance could be read ({0}): token balances are missing.', analysis.coverage.code ?? 'UNAVAILABLE'));
  else if (analysis.coverage.tokens === 'PARTIAL' || analysis.coverage.unchecked) lines.push(translate(language, 'Some token accounts could not be read or identified ({0}): holdings may be missing.', analysis.coverage.code ?? 'UNAVAILABLE'));
  if (analysis.prices.unavailable) lines.push(translate(language, 'CoinGecko prices could not be read ({0}).', analysis.prices.unavailable));
  lines.push(translate(language, 'Wallet balances only: DeFi positions (lending deposits, liquidity) are not included.'));
  return lines;
}
function concentrationLine(analysis: PortfolioAnalysis, language: Language): string[] {
  const c = analysis.concentration;
  if (!c) return [];
  if (c.valued === 1) return [translate(language, 'Concentration: a single valued holding makes up the whole valued total.')];
  return [c.valued > 3
    ? translate(language, 'Concentration: the largest holding is {0} of the valued total; the three largest together {1}.', formatAllocationShare(c.largestPerMille, language), formatAllocationShare(c.top3PerMille, language))
    : translate(language, 'Concentration: the largest holding is {0} of the valued total.', formatAllocationShare(c.largestPerMille, language))];
}
function pnlReason(reason: string, language: Language): string {
  if (reason === 'PLAN_REQUIRED') return translate(language, 'needs a paid CoinGecko plan (Analyst or above)');
  if (reason === 'NOT_CONFIGURED') return translate(language, 'CoinGecko is not configured on this FloFi deployment');
  if (reason === 'NOT_FOUND') return translate(language, 'CoinGecko has no PnL for this wallet');
  return translate(language, 'could not be read ({0})', reason);
}
function pnlLines(analysis: PortfolioAnalysis, language: Language, detailed: boolean): string[] {
  const summaries = analysis.networks ?? [{ name: 'Solana', pnl: analysis.pnl }];
  const lines: string[] = [];
  if (analysis.networks) {
    lines.push(...analysis.networks.map(({ name, pnl }) => pnl.status === 'OK'
      ? translate(language, '{0} · CoinGecko all-time PnL · realized {1} · unrealized {2}.', name,
        signedNumberUsd(pnl.realizedUsd, language), signedNumberUsd(pnl.unrealizedUsd, language))
      : translate(language, '{0} · CoinGecko PnL unavailable ({1}).', name, pnlReason(pnl.reason, language))));
  } else {
    const pnl: PortfolioPnl = analysis.pnl;
    if (pnl.status !== 'OK') return [translate(language, 'CoinGecko\'s wallet PnL: {0}. FloFi does not estimate it.', pnlReason(pnl.reason, language))];
    lines.push(translate(language, 'CoinGecko\'s PnL for this wallet on Solana (all-time, its own figures from the trades it tracked): realized {0} · unrealized {1}.',
      signedNumberUsd(pnl.realizedUsd, language), signedNumberUsd(pnl.unrealizedUsd, language)));
  }
  for (const { name, pnl } of summaries) if (pnl.status === 'OK' && pnl.stale)
    lines.push(translate(language, '{0} PnL is cached from {1}.', name, when(pnl.retrievedAt, language)));
  if (detailed) {
    for (const asset of analysis.assets.filter(item => item.pnl))
      lines.push(`${prefix(asset)} ${label(asset, language)}: ${translate(language, 'realized {0} · unrealized {1}', signedNumberUsd(asset.pnl!.realizedUsd, language), signedNumberUsd(asset.pnl!.unrealizedUsd, language))}`);
    if (summaries.some(n => n.pnl.status === 'OK' && n.pnl.morePages)) lines.push(translate(language, 'CoinGecko lists more traded tokens than FloFi read; held ones may be missing above.'));
    lines.push(translate(language, 'FloFi does not recompute these figures. Deposits, withdrawals and transfers are not trades, and price moves of what you hold are not realized profit.'));
  }
  if (summaries.some(n => n.pnl.status === 'OK')) lines.push('PnL: CoinGecko');
  return lines;
}
function moveText(asset: PortfolioAsset, language: Language): string {
  const move = asset.period!;
  if (move.unavailable) return translate(language, 'not measured: {0}', moveReason(move.unavailable, language));
  return translate(language, 'price {0} · {1} on the current balance', pctText(move.changePercentage, language, true), move.estimatedChangeUsd ? signedUsd(move.estimatedChangeUsd, language) : translate(language, 'not stated'));
}
function moveReason(code: string, language: Language): string {
  switch (code) {
    case 'NO_REFERENCE_PRICE': return translate(language, 'no CoinGecko price');
    case 'NO_CHANGE_STATED': return translate(language, 'CoinGecko states no 24h change');
    case 'NOT_READ': return translate(language, 'only the {0} largest holdings are measured over more than a day', String(PORTFOLIO_HISTORY_ASSETS));
    case 'NO_START_PRICE': return translate(language, 'no daily price at the period\'s start');
    case 'NO_POOL': return translate(language, 'CoinGecko lists no pool to chart it');
    case 'PLAN_REQUIRED': return translate(language, 'needs a paid CoinGecko plan (Analyst or above)');
    default: return translate(language, 'CoinGecko data could not be read ({0})', code);
  }
}
const periodName = (days: number, language: Language) => days === 1 ? translate(language, 'the past 24 hours') : translate(language, 'the past {0} days', String(days));
function performanceLines(view: PortfolioView, language: Language): string[] {
  const { analysis } = view, perf = analysis.performance, valued = analysis.assets.filter(asset => asset.valueUsd !== null);
  const lines = [translate(language, 'Period: {0} (largest holdings first):', periodName(perf.days, language)),
    ...valued.filter(asset => asset.position === null || asset.position <= PORTFOLIO_LISTED).map(asset => `${prefix(asset)} ${label(asset, language)}: ${moveText(asset, language)}`)];
  if (perf.estimatedChangeUsd !== null)
    lines.push(translate(language, 'Estimated value change from price moves on your current balances: {0} (covers {1} of {2} valued holdings, ≈ {3} of value).',
      signedUsd(perf.estimatedChangeUsd, language), String(perf.measured), String(perf.asked), usd(perf.coveredValueUsd ?? '0.00', language)));
  else lines.push(translate(language, 'No price move could be measured for your valued holdings over this period.'));
  lines.push(translate(language, 'This is an estimate from price moves only, as if your current balances had been held the whole period. It is not profit: deposits, withdrawals, transfers and trades in the period are not counted.'),
    translate(language, 'FloFi cannot state your actual return over this period: that needs your past balances and every deposit, withdrawal and trade, which FloFi does not index.'));
  if (perf.days === 1) lines.push(translate(language, 'CoinGecko states a rolling 24-hour change, not a calendar day.'));
  else lines.push(translate(language, 'Start prices are daily closes from CoinGecko\'s charts (the token\'s own, or its most liquid pool\'s).'));
  return lines;
}
function moversLines(view: PortfolioView, language: Language): string[] {
  const { analysis } = view, days = analysis.performance.days, listed = shown(analysis);
  const moved = listed.filter(asset => asset.period && !asset.period.unavailable && asset.period.changePercentage !== null)
    .toSorted((a, b) => b.period!.changePercentage! - a.period!.changePercentage!);
  const up = moved.filter(asset => asset.period!.changePercentage! > 0), down = moved.filter(asset => asset.period!.changePercentage! < 0);
  const flat = moved.filter(asset => asset.period!.changePercentage === 0), unmeasured = listed.filter(asset => !moved.includes(asset));
  const line = (asset: PortfolioAsset) => `${prefix(asset)} ${label(asset, language)}: ${pctText(asset.period!.changePercentage, language, true)}`;
  const lines = up.length ? [translate(language, 'Up in price ({0}):', periodName(days, language)), ...up.map(line)]
    : [translate(language, 'None of your measured holdings rose in price ({0}).', periodName(days, language))];
  if (down.length) lines.push(translate(language, 'Down:'), ...down.map(line));
  if (flat.length) lines.push(translate(language, 'Unchanged: {0}', flat.map(asset => label(asset, language)).join(', ')));
  if (unmeasured.length) lines.push(translate(language, 'Not measured: {0}', unmeasured.map(asset => `${label(asset, language)} (${asset.period?.unavailable ? moveReason(asset.period.unavailable, language) : asset.unvalued ? unvaluedText(asset, language) : translate(language, 'not stated')})`).join('; ')));
  lines.push(translate(language, 'These are price moves of the tokens (CoinGecko), not your profit or loss.'));
  if (days === 1) lines.push(translate(language, 'CoinGecko states a rolling 24-hour change, not a calendar day.'));
  return lines;
}
function footer(analysis: PortfolioAnalysis, language: Language): string[] {
  const lines = analysis.networks ? analysis.networks.filter(n => n.status === 'READ').map(n =>
    translate(language, '{0} on-chain balances read at {1}.', n.name, when(n.observedAt, language))) : [analysis.slot !== null ? translate(language, 'Balances: read on chain from Solana mainnet-beta at {0} (slot {1}).', when(analysis.observedAt, language), String(analysis.slot))
    : translate(language, 'Balances: read on chain from Solana mainnet-beta at {0}.', when(analysis.observedAt, language))];
  if (analysis.prices.retrievedAt && analysis.assets.some(a => a.valueSource === 'COINGECKO')) lines.push(analysis.prices.stale
    ? translate(language, 'Prices: CoinGecko onchain reference prices (GeckoTerminal), retrieved {0} and served from FloFi\'s cache after a failed refresh; not executable quotes.', when(analysis.prices.retrievedAt, language))
    : translate(language, 'Prices: CoinGecko onchain reference prices (GeckoTerminal), retrieved {0}; not executable quotes.', when(analysis.prices.retrievedAt, language)));
  if (analysis.assets.some(asset => asset.valueSource === 'COINGECKO_NATIVE'))
    lines.push(translate(language, 'Native ETH uses the CoinGecko Ether reference price.'));
  if (analysis.assets.some(asset => asset.tokenUnits))
    lines.push(translate(language, 'Stock token values use the on-chain token price and token count. Share amounts reflect the Robinhood multiplier.'));
  if (analysis.assets.some(asset => asset.valueSource === 'CHAINLINK')) lines.push(analysis.networks
    ? translate(language, 'Chainlink provides verified fallback prices where available.') : translate(language, 'Where CoinGecko stated no price, SOL, USDC or USDT is valued by this deployment\'s verified Chainlink feed.'));
  if (analysis.mocked) lines.push(translate(language, 'Test data: these balances or prices come from a loopback harness or a fixture, not from the public network.'));
  lines.push(translate(language, 'Read only: nothing was proposed, signed or sent. Information only: not a recommendation.'));
  return lines;
}
const PORTFOLIO_UNAVAILABLE: Readonly<Record<string, string>> = {
  PORTFOLIO_NETWORK_NOT_ENABLED: 'This FloFi deployment does not read Solana balances, so there is no portfolio to analyze.',
  PORTFOLIO_BALANCES_UNAVAILABLE: 'Your Solana balances could not be read right now; FloFi analyzes nothing without them.',
  PORTFOLIO_WALLET_MISMATCH: 'The balances read were not this wallet\'s, so FloFi shows nothing.',
  PORTFOLIO_BUSY: 'Too many balance reads are running right now; try again in a minute.',
  PORTFOLIO_REQUEST_INVALID: 'FloFi could not read that request.',
  PORTFOLIO_SOLANA_ADDRESS_INVALID: 'FloFi could not read that request.',
};
export const portfolioUnavailableText = (code: string, language: Language): string => PORTFOLIO_UNAVAILABLE[code] ? translate(language, PORTFOLIO_UNAVAILABLE[code]!)
  : code.startsWith('MARKET_DATA_') || code === 'MARKET_REQUEST_LIMITED' ? unavailableText(code, language) : translate(language, 'Your portfolio could not be analyzed right now ({0}); FloFi shows nothing in its place.', code);
type AnalysisTurn = Extract<PortfolioTurn, { kind: 'ANALYZE' }>;
export function portfolioOwner(turn: AnalysisTurn, solana: string | null, evm: string | null): string | null {
  if (turn.chains?.includes(SOLANA) && !solana) return null;
  if (turn.chains) return turn.chains.some(c => c !== SOLANA) ? normalizeEvmAddress(evm) : solana;
  return normalizeEvmAddress(evm) ?? solana;
}
export function portfolioOwnerMatches(context: PortfolioContext, solana: string | null, evm: string | null): boolean {
  if (!context.scope) return context.owner === solana;
  return context.owner === normalizeEvmAddress(evm) && (!context.scope.solana || context.scope.solana === solana);
}
export const portfolioWalletRequiredText = (language: Language, turn: AnalysisTurn): string =>
  turn.chains?.some(c => c !== SOLANA) ? translate(language, 'Connect the wallet for each selected network to analyze your portfolio.') :
  translate(language, 'Connect your Solana wallet to analyze its portfolio. FloFi reads its public balances; no signature is needed.');
const UNSUPPORTED_TEXT = {
  NETWORK: 'Portfolio Intelligence covers Solana, Base, Ethereum, Arbitrum One and Robinhood Chain mainnets.',
  PERIOD: 'FloFi measures price moves over up to 30 days (daily charts from CoinGecko). Ask for today, 7 days or 30 days.',
} as const;
export const portfolioUnsupportedText = (reason: keyof typeof UNSUPPORTED_TEXT, language: Language): string => translate(language, UNSUPPORTED_TEXT[reason]);

// ---------------------------------------------------------------------------------------------------------------- P10: the web chat's cards
/**
 * BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (P10): the same analysis in the web chat as FloFi's existing cards, charts and tables
 * (`domain/copilot-visuals.ts`, drawn by `components/copilot-rich-text.tsx`) instead of long lines. Every figure is the analysis's own (no PnL,
 * total or share is computed here); what is missing, partial or unvalued is still said; balances' read times and slots, and full contracts, are
 * left to the conversation's list and the research of one holding. A block that would not pass the chat's checks is simply not written.
 */
const decimalNumber = (value: string | null): number | null => value !== null && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
const networkName = (chain: string) => networkIdentity(chain)?.name ?? chain;
const cell = (value: string) => markdownText(value);
const mdTable = (header: readonly string[], align: readonly ('l' | 'r')[], rows: readonly (readonly string[])[]) => [`| ${header.join(' | ')} |`,
  `|${align.map(side => side === 'r' ? '--:' : ':--').join('|')}|`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n');
const markOf = (asset: PortfolioAsset) => {
  const symbol = visualLabel(shownText(asset.symbol), 20);
  return symbol ? { symbol, ...asset.chain === SOLANA ? { mint: asset.mint ?? WSOL } : {} } : undefined;
};
const shownText = (value: string | null) => shownInert(value, 20);
/**
 * A holding in a chart: its symbol, then its network in a multichain analysis (kept visible first on a narrow screen), then its name only when
 * another holding on the same network shares the symbol.
 */
const barLabel = (asset: PortfolioAsset, multichain: boolean, all: readonly PortfolioAsset[]) => {
  const symbol = shownText(asset.symbol) ?? '?';
  const shared = all.filter(other => other.chain === asset.chain && (shownText(other.symbol) ?? '?').toLowerCase() === symbol.toLowerCase()).length > 1;
  const name = shared ? shownInert(asset.name, 24) : null;
  return visualLabel(`${symbol}${multichain ? ` · ${networkName(asset.chain)}` : ''}${name ? ` (${name})` : ''}`, 60) ?? '?';
};
function metricsBlock(analysis: PortfolioAnalysis, language: Language, extra: readonly VisualFigure[] = []): string[] {
  const total = decimalNumber(analysis.valuation.totalUsd), c = analysis.concentration;
  const items: VisualFigure[] = [{ label: translate(language, analysis.valuation.complete ? 'Total value' : 'Total value (partial)'), value: total, format: 'usd' },
    { label: translate(language, 'Valued holdings'), value: analysis.valuation.valued, format: 'number' },
    ...c && c.valued > 1 ? [{ label: translate(language, 'Largest holding'), value: c.largestPerMille / 10, format: 'percent' as const }] : [],
    ...c && c.valued > 3 ? [{ label: translate(language, 'Three largest'), value: c.top3PerMille / 10, format: 'percent' as const }] : [], ...extra];
  const block = visualFence({ type: 'metrics', items: items.slice(0, 6) });
  return block ? [block] : [];
}
function allocationBlock(analysis: PortfolioAnalysis, language: Language): string[] {
  const multichain = !!analysis.networks, valued = analysis.assets.filter(asset => asset.valueUsd !== null && asset.perMille !== null);
  if (valued.length < 2) return [];
  const visual: Visual = { type: 'bar', title: translate(language, 'Share of the valued total'), format: 'percent',
    items: valued.slice(0, 12).map(asset => ({ label: barLabel(asset, multichain, analysis.assets), value: asset.perMille! / 10, ...markOf(asset) ? { asset: markOf(asset)! } : {} })),
    ...valued.length > 12 ? { note: translate(language, 'The 12 largest valued holdings.') } : {} };
  const block = visualFence(visual);
  return block ? [block] : [];
}
function holdingsTable(analysis: PortfolioAnalysis, language: Language, withChange: boolean): string[] {
  const list = shown(analysis), multichain = !!analysis.networks;
  if (!list.length) return [];
  const balance = (asset: PortfolioAsset) => asset.tokenUnits ? translate(language, '{0} underlying shares · {1} on-chain tokens', amount(asset, language),
    formatTokenAmount(asset.tokenUnits, asset.decimals, language)) : amount(asset, language);
  // The token as one cell (frontend review: a narrow table on mobile): native coins say so, a name only when it adds something, and the network
  // in a multichain analysis.
  const token = (asset: PortfolioAsset) => {
    const symbol = shownInert(asset.symbol, 20) ?? translate(language, 'unnamed token'), name = shownInert(asset.name, 24);
    const base = asset.native ? identity(asset, language) : name && name.toLowerCase() !== symbol.toLowerCase() ? `${symbol} (${name})` : symbol;
    return multichain ? `${base} · ${networkName(asset.chain)}` : base;
  };
  const header = ['#', translate(language, 'Token'), translate(language, 'Balance'), translate(language, 'Value'),
    translate(language, 'Weight'), ...withChange ? [translate(language, '24h price')] : []];
  const align: ('l' | 'r')[] = ['r', 'l', 'r', 'r', 'r', ...withChange ? ['r' as const] : []];
  const rows = list.map(asset => [asset.position === null ? '·' : String(asset.position), cell(token(asset)),
    cell(balance(asset)), asset.valueUsd === null ? cell(translate(language, 'not valued')) : cell(usd(asset.valueUsd, language)),
    asset.valueUsd === null ? '—' : cell(formatAllocationShare(asset.perMille ?? 0, language)), ...withChange ? [cell(pctText(asset.change24h, language, true))] : []]);
  const unvalued = list.filter(asset => asset.valueUsd === null).map(asset => `${token(asset)}: ${translate(language, 'not valued: {0}', unvaluedText(asset, language))}`);
  return [mdTable(header, align, rows), ...[...unvalued, ...restLine(analysis, language)].length ? [[...unvalued, ...restLine(analysis, language)].map(line => `- ${cell(line)}`).join('\n')] : []];
}
function pnlBlocks(analysis: PortfolioAnalysis, language: Language, detailed: boolean): string[] {
  const out: string[] = [];
  const networks = analysis.networks ?? [{ name: 'Solana', pnl: analysis.pnl }];
  const ok = networks.filter(n => n.pnl.status === 'OK');
  if (analysis.networks && ok.length) out.push(mdTable([translate(language, 'Network'), translate(language, 'Realized PnL'), translate(language, 'Unrealized PnL')], ['l', 'r', 'r'],
    networks.map(({ name, pnl }) => pnl.status === 'OK' ? [cell(name), cell(signedNumberUsd(pnl.realizedUsd, language)), cell(signedNumberUsd(pnl.unrealizedUsd, language))]
      : [cell(name), cell(pnlReason(pnl.reason, language)), '—'])));
  else if (!analysis.networks && analysis.pnl.status === 'OK') {
    const card = visualFence({ type: 'metrics', items: [{ label: translate(language, 'Realized PnL'), value: analysis.pnl.realizedUsd, format: 'usd' },
      { label: translate(language, 'Unrealized PnL'), value: analysis.pnl.unrealizedUsd, format: 'usd' }] });
    if (card) out.push(card);
  }
  const lines: string[] = [];
  if (!ok.length) lines.push(analysis.networks ? translate(language, 'CoinGecko PnL unavailable for the selected networks.') : translate(language, 'CoinGecko\'s wallet PnL: {0}. FloFi does not estimate it.', pnlReason(analysis.pnl.status === 'OK' ? '' : analysis.pnl.reason, language)));
  else lines.push(translate(language, 'PnL: CoinGecko\'s all-time figures from the trades it tracked; FloFi does not recompute them.'));
  for (const { name, pnl } of ok) if (pnl.status === 'OK' && pnl.stale) lines.push(translate(language, '{0} PnL is cached from {1}.', name, when(pnl.retrievedAt, language)));
  if (detailed) {
    const assets = analysis.assets.filter(item => item.pnl);
    if (assets.length) out.push(mdTable([translate(language, 'Token'), translate(language, 'Realized PnL'), translate(language, 'Unrealized PnL')], ['l', 'r', 'r'],
      assets.map(asset => [cell(label(asset, language)), cell(signedNumberUsd(asset.pnl!.realizedUsd, language)), cell(signedNumberUsd(asset.pnl!.unrealizedUsd, language))])));
    if (ok.some(n => n.pnl.status === 'OK' && n.pnl.morePages)) lines.push(translate(language, 'CoinGecko lists more traded tokens than FloFi read; held ones may be missing above.'));
    if (ok.length) lines.push(translate(language, 'Deposits, withdrawals and transfers are not trades, and price moves of what you hold are not realized profit.'));
  }
  return [...out, ...lines.length ? [lines.map(line => `- ${cell(line)}`).join('\n')] : []];
}
function moversBlocks(view: PortfolioView, language: Language): string[] {
  const { analysis } = view, days = analysis.performance.days, listed = shown(analysis), multichain = !!analysis.networks;
  const moved = listed.filter(asset => asset.period && !asset.period.unavailable && asset.period.changePercentage !== null)
    .toSorted((a, b) => b.period!.changePercentage! - a.period!.changePercentage!);
  const unmeasured = listed.filter(asset => !moved.includes(asset));
  const out: string[] = [];
  const chart = moved.length ? visualFence({ type: 'bar', title: translate(language, 'Price change ({0})', periodName(days, language)), format: 'percent',
    items: moved.slice(0, 12).map(asset => ({ label: barLabel(asset, multichain, listed), value: asset.period!.changePercentage!, ...markOf(asset) ? { asset: markOf(asset)! } : {} })) }) : null;
  const notes = [...unmeasured.length ? [translate(language, 'Not measured: {0}', unmeasured.map(asset => `${label(asset, language)} (${asset.period?.unavailable ? moveReason(asset.period.unavailable, language) : asset.unvalued ? unvaluedText(asset, language) : translate(language, 'not stated')})`).join('; '))] : [],
    translate(language, 'These are price moves of the tokens (CoinGecko), not your profit or loss.'), ...days === 1 ? [translate(language, 'CoinGecko states a rolling 24-hour change, not a calendar day.')] : []];
  // Without the chart (a block that does not pass the checks), the same lines as the plain answer, escaped, without repeating the notes.
  if (chart) out.push(chart);
  else if (moved.length) out.push(moversLines(view, language).filter(line => !notes.includes(line) && !line.startsWith(translate(language, 'Not measured: {0}', '').trim()))
    .map(cell).join('\n'));
  else out.push(cell(translate(language, 'None of your measured holdings rose in price ({0}).', periodName(days, language))));
  return [...out, notes.map(line => `- ${cell(line)}`).join('\n')];
}
function performanceBlocks(view: PortfolioView, language: Language): string[] {
  const { analysis } = view, perf = analysis.performance, multichain = !!analysis.networks;
  const valued = analysis.assets.filter(asset => asset.valueUsd !== null && (asset.position === null || asset.position <= PORTFOLIO_LISTED));
  const estimate = decimalNumber(perf.estimatedChangeUsd);
  const card = visualFence({ type: 'metrics', items: [{ label: translate(language, 'Estimated change ({0})', periodName(perf.days, language)), value: estimate, format: 'usd' },
    { label: translate(language, 'Holdings measured'), value: perf.measured, format: 'number' }, { label: translate(language, 'Valued holdings'), value: perf.asked, format: 'number' },
    { label: translate(language, 'Value covered'), value: decimalNumber(perf.coveredValueUsd), format: 'usd' }] });
  const rows = valued.map(asset => [cell(barLabel(asset, false, valued)), ...multichain ? [cell(networkName(asset.chain))] : [],
    cell(asset.period?.unavailable ? translate(language, 'not measured: {0}', moveReason(asset.period.unavailable, language)) : pctText(asset.period?.changePercentage ?? null, language, true)),
    cell(asset.period?.estimatedChangeUsd ? signedUsd(asset.period.estimatedChangeUsd, language) : translate(language, 'not stated'))]);
  const notes = [...estimate === null ? [translate(language, 'No price move could be measured for your valued holdings over this period.')] : [],
    translate(language, 'An estimate from price moves only, as if your current balances had been held the whole period: not profit, and not your actual return (deposits, withdrawals, transfers and trades are not counted).'),
    perf.days === 1 ? translate(language, 'CoinGecko states a rolling 24-hour change, not a calendar day.') : translate(language, 'Start prices are daily closes from CoinGecko\'s charts (the token\'s own, or its most liquid pool\'s).')];
  return [...card ? [card] : [], ...rows.length ? [mdTable([translate(language, 'Token'), ...multichain ? [translate(language, 'Network')] : [], translate(language, 'Price change'),
    translate(language, 'On the current balance')], ['l', ...multichain ? ['l' as const] : [], 'r', 'r'], rows)] : [], notes.map(line => `- ${cell(line)}`).join('\n')];
}
/** One line of sources instead of a line per network: when balances and prices were read, and what else priced a holding. */
function sourcesLine(analysis: PortfolioAnalysis, language: Language): string {
  const read = analysis.networks?.filter(n => n.status === 'READ').map(n => n.observedAt).filter((at): at is string => !!at).sort()[0] ?? analysis.observedAt;
  const parts = [translate(language, 'Balances read on chain: {0}.', when(read, language))];
  if (analysis.prices.retrievedAt && analysis.assets.some(a => a.valueSource === 'COINGECKO')) parts.push(analysis.prices.stale
    ? translate(language, 'Prices: CoinGecko onchain reference, {0} (cached after a failed refresh); not executable quotes.', when(analysis.prices.retrievedAt, language))
    : translate(language, 'Prices: CoinGecko onchain reference, {0}; not executable quotes.', when(analysis.prices.retrievedAt, language)));
  if (analysis.assets.some(asset => asset.valueSource === 'COINGECKO_NATIVE')) parts.push(translate(language, 'Native ETH uses the CoinGecko Ether reference price.'));
  if (analysis.assets.some(asset => asset.valueSource === 'CHAINLINK')) parts.push(translate(language, 'Chainlink provides verified fallback prices where available.'));
  if (analysis.assets.some(asset => asset.tokenUnits)) parts.push(translate(language, 'Stock token values use the on-chain token price and token count. Share amounts reflect the Robinhood multiplier.'));
  return parts.join(' ');
}
function portfolioRichText(ask: PortfolioAsk, view: PortfolioView, language: Language): string {
  const { analysis } = view, list = shown(analysis);
  const blocks: string[] = [`### ${cell(headline(view, language))}`];
  if (ask === 'MOVERS') blocks.push(...moversBlocks(view, language));
  else if (ask === 'PERFORMANCE') blocks.push(...performanceBlocks(view, language), ...pnlBlocks(analysis, language, false));
  else if (ask === 'PNL') blocks.push(...pnlBlocks(analysis, language, true));
  else {
    blocks.push(...metricsBlock(analysis, language));
    if (ask !== 'VALUE') blocks.push(...allocationBlock(analysis, language));
    blocks.push(...holdingsTable(analysis, language, ask === 'OVERVIEW'));
    if (ask === 'OVERVIEW') blocks.push(...pnlBlocks(analysis, language, false));
  }
  const coverage = coverageLines(analysis, language);
  blocks.push(coverage.map(line => `- ${cell(line)}`).join('\n'), cell(sourcesLine(analysis, language)));
  if (analysis.mocked) blocks.push(cell(translate(language, 'Test data: these balances or prices come from a loopback harness or a fixture, not from the public network.')));
  if (list.some(asset => asset.position !== null)) blocks.push(cell(translate(language, 'Refer to a holding by its number ("research the 2nd"), or ask about another period ("and over 30 days?").')));
  blocks.push(`*${cell(translate(language, 'Read only: nothing was proposed, signed or sent. Information only: not a recommendation.'))}*`);
  return blocks.join('\n\n');
}

/** The text of an analysis for the question asked. `rich` (the web chat): FloFi's cards, charts and tables (P10); else plain lines (a chat channel). */
export function portfolioAnswerText(ask: PortfolioAsk, view: PortfolioView, language: Language, rich = false): string {
  if (rich) return portfolioRichText(ask, view, language);
  const { analysis } = view, list = shown(analysis);
  const body: string[] = [headline(view, language)];
  if (ask === 'MOVERS') body.push(...moversLines(view, language));
  else if (ask === 'PERFORMANCE') body.push(...performanceLines(view, language), ...pnlLines(analysis, language, false));
  else if (ask === 'PNL') body.push(...pnlLines(analysis, language, true));
  else {
    body.push(...list.map(asset => holdingLine(asset, language, ask === 'OVERVIEW')), ...restLine(analysis, language));
    if (ask !== 'VALUE') body.push(...concentrationLine(analysis, language));
    if (ask === 'OVERVIEW') body.push(...pnlLines(analysis, language, false));
  }
  body.push(...coverageLines(analysis, language), ...footer(analysis, language));
  if (list.some(asset => asset.position !== null)) body.push(translate(language, 'Refer to a holding by its number ("research the 2nd"), or ask about another period ("and over 30 days?").'));
  return body.join('\n');
}
/** The numbered holdings as the conversation's list, by network and exact contract/mint (native SOL at the wrapped SOL mint, which FloFi's swaps read as SOL). */
export function portfolioList(analysis: PortfolioAnalysis): MarketTokenRef[] {
  return shown(analysis).filter(asset => asset.position !== null).map(asset => ({ ...asset.chain !== SOLANA ? { chain: asset.chain } : {},
    address: asset.mint ?? (asset.chain === SOLANA ? WSOL : 'native'), symbol: asset.symbol, name: asset.name, decimals: asset.decimals }));
}

/**
 * The answer to a portfolio turn from the facts read this message, or the read FloFi needs first. `context`: what the next message may refer to
 * (the numbered holdings, for this owner). When the surface already read this message and still lacks the answer, FloFi says what it could not read.
 */
export function portfolioAnswer(turn: AnalysisTurn, owner: string, facts: readonly PortfolioFact[] | undefined, read: boolean, language: Language, solana: string | null, rich = false):
  { readonly text: string; readonly read?: { readonly kind: 'PORTFOLIO'; readonly owner: string; readonly days: number; readonly scope?: PortfolioScope };
    readonly context?: MarketContext & { readonly portfolio: PortfolioContext } } {
  const chains = turn.chains ?? [...EVM_CHAINS, ...solana ? [SOLANA] : []];
  const selection = normalizeEvmAddress(owner) ? { scope: { chains, ...solana && chains.includes(SOLANA) ? { solana } : {} } } : {};
  const key = portfolioKey(owner, turn.days, selection.scope), found = facts?.find(item => item.key === key && item.owner === owner);
  if (!found) return read ? { text: portfolioUnavailableText('PORTFOLIO_UNAVAILABLE', language) } : { text: '', read: { kind: 'PORTFOLIO', owner, days: turn.days, ...selection } };
  const analysis = found.view?.analysis;
  if (!found.view || !analysis || portfolioKey(analysis.owner, analysis.performance.days, analysis.scope) !== key
    || analysis.assets.some(a => !(selection.scope?.chains ?? [SOLANA]).includes(a.chain))) {
    if (selection.scope && (found.unavailable === 'PORTFOLIO_NETWORK_NOT_ENABLED' || found.unavailable === 'PORTFOLIO_BALANCES_UNAVAILABLE'))
      return { text: translate(language, 'No balances could be read for the selected networks ({0}).', found.unavailable) };
    return { text: portfolioUnavailableText(found.unavailable ?? 'PORTFOLIO_UNAVAILABLE', language) };
  }
  return { text: portfolioAnswerText(turn.ask, found.view, language, rich),
    context: { list: portfolioList(analysis), ask: null, focus: [], portfolio: { owner, ask: turn.ask, days: turn.days, ...selection } } };
}
