// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what FloFi's Chat and Copilot know about Kamino Lend and Jupiter Lend, deterministically.
 *
 *  - Words: which lending protocol, market and amount form the person wrote (a model never decides any of them; "Jupiter" alone is the swap
 *    aggregator; "all", "my debt", "half" are read here and filled only from a verified position).
 *  - Reads FloFi makes on request (`CopilotLendingRead`): the connected Solana owner's positions and the deterministic market comparison, both
 *    through the shared server reads (`server/solana-lending-reads.ts`, via `app/solana-lending-action.ts`). The surface performs the read and
 *    answers the same message again with it (as BUILD-P1 pool reads); a surface that cannot read says so — nothing is estimated.
 *  - Answers: the comparison (its stated rule, ranked eligible markets, base APR vs derived APY, incentives apart, freshness, unavailable protocols,
 *    Earn-is-not-collateral) and the positions (protocol-native metrics, partial coverage notices). Never "safe", never a promise of returns.
 *
 * Pure: no network, wallet, clock or model. Copy is English with its Portuguese in `i18n/pt-solana-lending-chat.ts` (`translate`).
 */
import { SOLANA_LENDING_ASSETS, SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { solanaLendingFullRepayCeiling } from '@defi-workflow-engine/reference-compiler';
import { translate } from '../i18n/translate';
import { formatTokenAmount } from './jupiter-authoring';
import { solanaLendingMarketOption, solanaLendingMarketOptions, SOLANA_LENDING_PROTOCOL_LABELS, type SolanaLendingAction, type SolanaLendingMarketOption,
  type SolanaLendingProtocolId } from './solana-lending-authoring';

type Language = 'EN' | 'PT';
// ---------------------------------------------------------------------------------------------------------------- facts (JSON, as the reads return them)
type TokenAmount = { readonly mint: string; readonly symbol: string | null; readonly decimals: number; readonly amount: string };
export type LendingPositionView =
  | { readonly model: 'KAMINO_OBLIGATION'; readonly obligation: string; readonly exists: boolean; readonly elevationGroup: number;
      readonly deposits: readonly (TokenAmount & { readonly reserve: string })[]; readonly borrows: readonly (TokenAmount & { readonly reserve: string })[];
      readonly ltvBps: number | null; readonly maxLtvBps: number | null; readonly liquidationLtvBps: number | null; readonly slot: number }
  | { readonly model: 'JUPITER_VAULT'; readonly vaultId: number; readonly position: string | null; readonly nftId: number | null; readonly exists: boolean;
      readonly collateral: TokenAmount; readonly debt: TokenAmount; readonly debtRatioBps: number | null; readonly collateralFactorBps: number;
      readonly liquidationThresholdBps: number; readonly slot: number }
  | { readonly model: 'JUPITER_EARN'; readonly fTokenMint: string; readonly shares: string; readonly underlying: TokenAmount; readonly slot: number };
export type LendingPositionFact = { readonly protocol: SolanaLendingProtocolId; readonly marketId: string | null; readonly view: LendingPositionView; readonly manageable: boolean };
export type LendingPositionsRead = { readonly positions: readonly LendingPositionFact[];
  readonly notices: readonly { readonly protocol: string; readonly reason: string; readonly position: string | null }[]; readonly complete: boolean;
  readonly provenance?: Readonly<Partial<Record<string, string>>>;
  /** When each protocol was read (ISO time; possibly from the shared 30 s cache). */ readonly observedAt?: Readonly<Partial<Record<string, string>>> };
export type LendingCandidate = { readonly protocol: string; readonly providerLabel: string; readonly product: string; readonly marketId: string; readonly label: string;
  readonly rank: number | null; readonly eligible: boolean; readonly reasons: readonly string[]; readonly aprBps: number | null; readonly apyBps: number | null;
  readonly rewardsAprBps: number | null; readonly incentives: string; readonly utilizationBps: number | null; readonly availableLiquidity: string | null;
  readonly collateralEligible: boolean; readonly maxLtvBps: number | null; readonly liquidationThresholdBps: number | null; readonly slot: number;
  readonly observedAt: string; readonly ageSeconds: number; readonly provenance: string };
export type LendingComparison = { readonly query: { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint: string | null };
  readonly rule: string; readonly candidates: readonly LendingCandidate[]; readonly leader: string | null; readonly notes: readonly string[] };
export type CopilotLendingQuery = { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint?: string };
/** A read FloFi asks the surface to make (read-only) before it answers the same message again. */
export type CopilotLendingRead = { readonly kind: 'POSITIONS' } | { readonly kind: 'COMPARE'; readonly queries: readonly CopilotLendingQuery[] };
/**
 * Facts the surface read for the connected Solana mainnet owner this turn: its positions (or why they are unavailable) and comparisons by query.
 * Absent: nothing read here.
 */
export type CopilotLendingFacts = { readonly owner: string | null;
  readonly positions?: LendingPositionsRead | { readonly unavailable: string };
  readonly comparisons?: readonly { readonly key: string; readonly comparison: LendingComparison | null; readonly unavailable?: string }[] };
/** FloFi's own lending copy in the reply language (English keys; Portuguese in `i18n/pt-solana-lending-chat.ts`). */
export const lendingCopy = (language: Language, english: string, ...values: readonly string[]): string => translate(language, english, ...values);
export const lendingQueryKey = (query: CopilotLendingQuery): string => `${query.operation}:${query.mint}:${query.collateralMint ?? ''}`;
export const MAX_LENDING_QUERIES = 3;

// ---------------------------------------------------------------------------------------------------------------- words
const KAMINO = /(?<![\p{L}\p{N}])(?:kamino(?:\s+lend(?:ing)?)?|klend)(?![\p{L}\p{N}])/iu;
const JUPITER_LEND = /(?<![\p{L}\p{N}])(?:jupiter\s+lend(?:ing)?|jup\s+lend|jlend)(?![\p{L}\p{N}])/iu;
const AAVE = /(?<![\p{L}\p{N}])aave(?![\p{L}\p{N}])/iu;
/** The lending protocols the text names (in its own words), and whether it names Aave. */
export function lendingProtocolsWritten(text: string): { readonly aave: boolean; readonly protocols: readonly SolanaLendingProtocolId[] } {
  return { aave: AAVE.test(text), protocols: [...KAMINO.test(text) ? ['kamino-lend' as const] : [], ...JUPITER_LEND.test(text) ? ['jupiter-lend' as const] : []] };
}
const SYMBOLS = ['SOL', 'USDC', 'USDT'] as const;
type Symbol = (typeof SYMBOLS)[number];
const symbolWritten = (text: string, symbol: string) => new RegExp(`(?<![A-Za-z0-9.])${symbol}(?![A-Za-z0-9])`, 'i').test(text);
/** The Solana lending assets the text writes (SOL, USDC, USDT), in that order. */
export const lendingAssetsWritten = (text: string): readonly Symbol[] => SYMBOLS.filter(symbol => symbolWritten(text, symbol));
/** The market words a request uses: a registry id, a vault (pair or number), Earn, collateral. */
export function lendingMarketWords(text: string): { readonly id: string | null; readonly earn: boolean; readonly vault: boolean; readonly collateral: boolean;
  readonly debt: 'USDC' | 'USDT' | null; readonly vaultNumber: string | null } {
  const id = /\b(kamino-main-(?:sol|usdc|usdt)|jupiter-lend-(?:earn-(?:sol|usdc|usdt)|vault-[12]))\b/i.exec(text)?.[1]?.toLowerCase() ?? null;
  const pair = /\bSOL\s*\/\s*(USDC|USDT)\b/i.exec(text)?.[1]?.toUpperCase() as 'USDC' | 'USDT' | undefined;
  return { id, earn: /\bearn\b/i.test(text), vault: /\b(?:vaults?|cofres?)\b/i.test(text) || Boolean(pair), collateral: /\b(?:collateral|colateral|garantia)\b/i.test(text),
    debt: pair ?? null, vaultNumber: /\b(?:vault|cofre)\s*#?\s*([12])\b/i.exec(text)?.[1] ?? null };
}
const FULL = /(?<![\p{L}])(?:all|everything|entire|whole|full|fully|in\s+full|max|maximum|tudo|toda|todo|total|totalmente|integral|integralmente|inteir[oa])(?![\p{L}])/iu;
const MY = String.raw`(?:my|the|meu|minha|meus|minhas|o|a)\s+(?:[\p{L}\p{N}/]+\s+){0,3}?`;
const MY_DEBT = new RegExp(String.raw`(?<![\p{L}])${MY}(?:debts?|loans?|borrows?|d[íi]vidas?|empr[ée]stimos?)(?![\p{L}])`, 'iu');
const MY_SUPPLY = new RegExp(String.raw`(?<![\p{L}])${MY}(?:collateral|colateral|garantia|deposits?|dep[óo]sitos?|supply|positions?|posi[çc](?:[ãa]o|[õo]es))(?![\p{L}])`, 'iu');
const HALF = /(?<![\p{L}\p{N}])(?:half|metade|50\s?%)(?![\p{L}\p{N}])/iu;
/**
 * How a Repay / Withdraw without a written amount states it: half, or all of the position ("all", "my debt", "minha dívida", "my collateral"); null
 * when it says neither. Only a verified position turns this into an amount (rounded down for half; FloFi's bound for all).
 */
export function lendingAmountForm(text: string, action: SolanaLendingAction): 'HALF' | 'FULL' | null {
  if (action !== 'repay' && action !== 'withdraw') return null;
  if (HALF.test(text)) return 'HALF';
  if (FULL.test(text) || (action === 'repay' ? MY_DEBT : MY_SUPPLY).test(text)) return 'FULL';
  return null;
}
const EXACT = /(?<![\p{L}])(?:exact(?:ly)?|precisely|partial(?:ly)?|not\s+(?:all|everything|the\s+whole)|exat[oa]s?|exatamente|parcial(?:mente)?|n[ãa]o\s+(?:tudo|todo|toda|integral))(?![\p{L}])/iu;
/**
 * Whether the text explicitly asks for an exact (partial) amount ("exactly 60", "not all", "só parcial"): only that turns a "repay all" /
 * "withdraw all" step being edited into an exact amount; a bare new amount is its new ceiling / expected amount.
 */
export const lendingExactWritten = (text: string): boolean => EXACT.test(text);
const LENDING_CONTEXT = /(?<![\p{L}])(?:lend\w*|borrow\w*|loans?|supply|suppl(?:ied|ying)|deposit\w*|collateral|debts?|repay\w*|withdraw\w*|empr[ée]st\w*|colateral|garantia|d[íi]vidas?|deposit\w*|aplic\w*|fornec\w*|sac\w*|retir\w*|pag\w*|quit\w*|rendimentos?|yield|apy|apr|juros|interest)(?![\p{L}])/iu;
const SOLANA = /(?<![\p{L}])solana(?![\p{L}])/iu;
/**
 * Whether the text is about lending on Solana: a Solana lending protocol named, or lending words with Solana or SOL ("my SOL collateral") — and not
 * about Aave (which FloFi lends on its EVM networks).
 */
export const solanaLendingTalk = (text: string): boolean => lendingProtocolsWritten(text).protocols.length > 0
  || (!lendingProtocolsWritten(text).aave && LENDING_CONTEXT.test(text) && (SOLANA.test(text) || symbolWritten(text, 'SOL')));

// ---------------------------------------------------------------------------------------------------------------- local questions and refusals
const COMPARE = /(?<![\p{L}])(?:compare|comparison|compar[ae]r?|compara[çc][ãa]o|which\s+(?:protocol|one|is)|qual\s+(?:protocolo|deles|[ée]\s+(?:melhor|mais))|best|lowest|highest|cheapest|melhor(?:es)?|menor|maior|mais\s+barat[oa])(?![\p{L}])/iu;
const RATE = /(?<![\p{L}])(?:rates?|yields?|apy|apr|interest|taxas?|rendimentos?|juros|cost|custo|borrowing|deposit\w*|supply\w*|lend\w*|empr[ée]st\w*)(?![\p{L}])/iu;
const BORROW = /(?<![\p{L}])(?:borrow\w*|loans?|debts?|empr[ée]st(?:imo|ar)\s+(?:de|para\s+mim)|tomar|pegar|d[íi]vidas?|juros\s+de\s+empr[ée]stimo|taxa\s+de\s+empr[ée]stimo)(?![\p{L}])/iu;
const SHOW = /(?<![\p{L}])(?:show|list|see|view|display|what\s+are|which\s+are|mostr\w*|list\w*|ver|veja|quais\s+s[ãa]o|exib\w*)(?![\p{L}])/iu;
const POSITIONS = /(?<![\p{L}])(?:positions?|posi[çc](?:[ãa]o|[õo]es)|loans?|empr[ée]stimos|debts?|d[íi]vidas|deposits|dep[óo]sitos)(?![\p{L}])/iu;
const LEVERAGE = /(?<![\p{L}])(?:leverage[ds]?|leveraging|multiply|looping|loop|alavanc\w*|multiplic\w*)(?![\p{L}])/iu;
const MIGRATE = /(?<![\p{L}])(?:migrat\w*|refinanc\w*|migr\w*|move\s+(?:my|the)\s+(?:[\p{L}]+\s+){0,3}?(?:loan|debt|position|deposit|collateral)s?|transfer\s+my\s+(?:loan|debt|position)|mov[ae]r?\s+(?:o|a|meu|minha)\s+(?:[\p{L}]+\s+){0,3}?(?:empr[ée]stimo|d[íi]vida|posi[çc][ãa]o|dep[óo]sito))(?![\p{L}])/iu;
const AUTOMATE = /(?<![\p{L}])(?:every\s+(?:day|week|month|hour)|daily|weekly|monthly|automat\w*|recurring|todo\s+(?:dia|m[êe]s)|toda\s+semana|diariamente|semanalmente|mensalmente|recorrente)(?![\p{L}])/iu;
export type LendingLocalTurn =
  | { readonly kind: 'COMPARE'; readonly queries: readonly CopilotLendingQuery[]; readonly protocols: readonly SolanaLendingProtocolId[] }
  | { readonly kind: 'POSITIONS' }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'LEVERAGE' | 'MIGRATION' | 'AUTOMATION' };
const MINT: Readonly<Record<Symbol, string>> = Object.freeze(Object.fromEntries(SOLANA_LENDING_ASSETS.map(asset => [asset.symbol, asset.mint])) as Record<Symbol, string>);
const assetOfMint = (mint: string) => SOLANA_LENDING_ASSETS.find(asset => asset.mint === mint) ?? null;
/** The collateral asset a borrow question names ("for my SOL collateral", "against SOL", "com colateral de SOL"), or null. */
function collateralWritten(text: string): Symbol | null {
  const forms = [/(?:against|for|with|using|com|contra|usando|sobre)\s+(?:my\s+|meu\s+|minha\s+|o\s+|a\s+)?(SOL|USDC|USDT)\b/i, /\b(SOL|USDC|USDT)\s+(?:as\s+)?(?:collateral|colateral|garantia)/i,
    /(?:collateral|colateral|garantia)\s+(?:de|of|in|em)?\s*(?:my\s+|meu\s+)?(SOL|USDC|USDT)\b/i];
  for (const form of forms) { const hit = form.exec(text)?.[1]; if (hit) return hit.toUpperCase() as Symbol; }
  return null;
}
/**
 * A read-only lending question FloFi answers itself (a comparison, the owner's positions) or a lending request it does not offer (leverage /
 * multiply, migration / refinancing, automation), or null. Only about Solana lending; Aave rates are never read here.
 */
export function lendingLocalTurn(text: string): LendingLocalTurn | null {
  if (!solanaLendingTalk(text)) return null;
  const named = lendingProtocolsWritten(text).protocols;
  if (LEVERAGE.test(text)) return { kind: 'UNSUPPORTED', reason: 'LEVERAGE' };
  if (MIGRATE.test(text) && (named.length > 0 || /(?<![\p{L}])(?:to|para)\s+(?:kamino|jupiter)/iu.test(text))) return { kind: 'UNSUPPORTED', reason: 'MIGRATION' };
  if (AUTOMATE.test(text)) return { kind: 'UNSUPPORTED', reason: 'AUTOMATION' };
  if (SHOW.test(text) && POSITIONS.test(text) && !/\d/.test(text)) return { kind: 'POSITIONS' };
  if (!COMPARE.test(text) || !RATE.test(text) || /\d/.test(text.replace(/\bvault\s*[12]\b/gi, ''))) return null;
  const borrow = BORROW.test(text), assets = lendingAssetsWritten(text), collateral = borrow ? collateralWritten(text) : null;
  const wanted = (borrow ? assets.filter(asset => asset !== collateral) : assets);
  const list: readonly Symbol[] = wanted.length ? wanted : borrow ? collateral === 'SOL' ? ['USDC', 'USDT'] : SYMBOLS : SYMBOLS;
  const queries = list.slice(0, MAX_LENDING_QUERIES).map(asset => ({ operation: borrow ? 'borrow' as const : 'supply' as const, mint: MINT[asset],
    ...collateral ? { collateralMint: MINT[collateral] } : {} }));
  return { kind: 'COMPARE', queries, protocols: named };
}

// ---------------------------------------------------------------------------------------------------------------- answers
const pct = (bps: number | null) => bps === null ? null : `${(bps / 100).toFixed(2)}%`;
const unavailableText = (language: Language) => translate(language, 'unavailable');
const ageText = (seconds: number, language: Language) => seconds < 120 ? translate(language, '{0} s old', String(seconds)) : translate(language, '{0} min old', String(Math.floor(seconds / 60)));
const REASON: Readonly<Record<string, string>> = Object.freeze({
  MARKET_UNAVAILABLE: 'market unavailable', OPERATION_UNSUPPORTED: 'does not take this operation', NOT_A_CHAIN_READ: 'not read from the chain', STALE: 'data too old to rank',
  COLLATERAL_ONLY: 'a Borrow vault collateral deposit: it backs a loan and earns no supply rate there', RATE_UNAVAILABLE: 'rate unavailable', CAP_EXCEEDED: 'protocol cap reached',
  LIQUIDITY_INSUFFICIENT: 'not enough available liquidity' });
const reasonText = (code: string, language: Language) => translate(language, REASON[code] ?? code);
const protocolLabel = (protocol: string) => SOLANA_LENDING_PROTOCOL_LABELS[protocol as SolanaLendingProtocolId] ?? protocol;
function candidateLine(c: LendingCandidate, operation: 'supply' | 'borrow', decimals: number, symbol: string, language: Language): string {
  const apr = pct(c.aprBps), apy = pct(c.apyBps);
  const rate = apr === null ? operation === 'supply' ? translate(language, 'base supply APR unavailable') : translate(language, 'base borrow APR unavailable')
    : operation === 'supply' ? translate(language, 'base supply APR {0} (APY {1}, derived)', apr, apy ?? unavailableText(language))
    : translate(language, 'base borrow APR {0} (APY {1}, derived)', apr, apy ?? unavailableText(language));
  const incentives = c.rewardsAprBps !== null ? translate(language, 'incentives {0} APR, listed separately', pct(c.rewardsAprBps)!)
    : c.incentives === 'NOT_INCLUDED' ? translate(language, 'incentives not included') : null;
  const liquidity = c.availableLiquidity === null ? translate(language, 'available liquidity {0}', unavailableText(language))
    : translate(language, 'available liquidity {0} {1}', formatTokenAmount(c.availableLiquidity, decimals), symbol);
  const collateral = operation === 'borrow' && c.maxLtvBps !== null ? translate(language, 'max LTV {0}, liquidation threshold {1}', pct(c.maxLtvBps)!, pct(c.liquidationThresholdBps) ?? unavailableText(language)) : null;
  const read = translate(language, 'slot {0}, {1}', String(c.slot), ageText(c.ageSeconds, language));
  const mocked = c.provenance === 'MOCKED' ? translate(language, 'MOCKED data') : null;
  return [`${c.label} (${c.providerLabel})`, rate, ...incentives ? [incentives] : [], ...c.utilizationBps !== null ? [translate(language, 'utilization {0}', pct(c.utilizationBps)!)] : [],
    liquidity, ...collateral ? [collateral] : [], read, ...mocked ? [mocked] : []].join(' · ');
}
/**
 * The deterministic answer to one comparison: the stated rule, the ranked eligible markets, the markets that are listed but not ranked (with why),
 * unavailable protocols and the protocol differences that matter. It never chooses for the person.
 */
export function lendingComparisonAnswer(comparison: LendingComparison, language: Language): string {
  const asset = assetOfMint(comparison.query.mint), collateral = comparison.query.collateralMint ? assetOfMint(comparison.query.collateralMint) : null;
  const symbol = asset?.symbol ?? comparison.query.mint, decimals = asset?.decimals ?? 0, supply = comparison.query.operation === 'supply';
  const head = supply ? translate(language, 'Supplying {0} on Solana, ranked by the highest base supply APR:', symbol)
    : collateral ? translate(language, 'Borrowing {0} against {1} collateral on Solana, ranked by the lowest base borrow APR:', symbol, collateral.symbol)
    : translate(language, 'Borrowing {0} on Solana, ranked by the lowest base borrow APR:', symbol);
  const ranked = comparison.candidates.filter(c => c.rank !== null).sort((a, b) => a.rank! - b.rank!);
  const listed = comparison.candidates.filter(c => c.rank === null);
  const lines = [head, ...ranked.map(c => `${c.rank}. ${candidateLine(c, comparison.query.operation, decimals, symbol, language)}`),
    ...listed.map(c => translate(language, 'Not ranked: {0} — {1}.', candidateLine(c, comparison.query.operation, decimals, symbol, language),
      c.reasons.map(code => reasonText(code, language)).join(', ') || translate(language, 'not eligible')))];
  const notes: string[] = [];
  for (const note of comparison.notes) {
    const unavailable = /^PROTOCOL_UNAVAILABLE:([a-z-]+):([A-Z0-9_]+)$/.exec(note);
    if (unavailable) notes.push(translate(language, '{0} data is unavailable right now ({1}); it is not compared.', protocolLabel(unavailable[1]!), unavailable[2]!));
    else if (note === 'NO_ELIGIBLE_MARKET') notes.push(translate(language, 'No market is eligible right now.'));
    else if (note === 'EARN_NOT_COLLATERAL') notes.push(translate(language, 'A Jupiter Lend Earn deposit is never collateral for a loan; a Kamino Lend deposit can back a Kamino Lend loan, and a Jupiter Lend Borrow vault takes its own collateral.'));
  }
  if (!supply) notes.push(translate(language, 'Kamino Lend borrows against your whole obligation (cross-collateral); a Jupiter Lend vault is isolated (one collateral, one debt). Each protocol enforces its own liquidation limits.'));
  notes.push(translate(language, 'APR is the protocol\'s base rate read on chain; APY is derived from it (continuous compounding). Incentives never change the order.'),
    translate(language, 'Rates are variable: this is a snapshot at the slot shown, not a promise of returns. FloFi does not choose for you: name the protocol you want.'));
  return [...lines, ...notes].join('\n');
}
const amountOf = (token: TokenAmount) => `${formatTokenAmount(token.amount, token.decimals)} ${token.symbol ?? token.mint}`;
const short = (address: string | null) => address ? `${address.slice(0, 4)}…${address.slice(-4)}` : '—';
const kaminoMarketOf = (reserve: string) => SOLANA_LENDING_PROFILES.find(profile => profile.protocol === 'kamino-lend')?.markets.find(market => market.address === reserve) ?? null;
function positionLine(fact: LendingPositionFact, language: Language): string {
  const v = fact.view;
  if (v.model === 'KAMINO_OBLIGATION') {
    const deposits = v.deposits.map(amountOf).join(', ') || translate(language, 'nothing'), borrows = v.borrows.map(amountOf).join(', ') || translate(language, 'nothing');
    const risk = v.ltvBps === null ? translate(language, 'LTV {0}', unavailableText(language))
      : translate(language, 'LTV {0} (max LTV {1}, liquidation LTV {2})', pct(v.ltvBps)!, pct(v.maxLtvBps) ?? unavailableText(language), pct(v.liquidationLtvBps) ?? unavailableText(language));
    return [translate(language, 'Kamino Lend obligation {0}: supplied {1}; borrowed {2}; {3}', short(v.obligation), deposits, borrows, risk),
      ...fact.manageable ? [] : [translate(language, 'shown read-only (FloFi does not manage this obligation)')], translate(language, 'slot {0}', String(v.slot))].join(' · ');
  }
  if (v.model === 'JUPITER_VAULT') {
    const option = fact.marketId ? solanaLendingMarketOption(fact.marketId, 'supply') : null;
    const risk = v.debtRatioBps === null ? translate(language, 'debt ratio {0}', unavailableText(language))
      : translate(language, 'debt ratio {0} (max LTV {1}, liquidation threshold {2})', pct(v.debtRatioBps)!, pct(v.collateralFactorBps)!, pct(v.liquidationThresholdBps)!);
    return [translate(language, '{0} position {1}: collateral {2}; debt {3}; {4}', option?.label ?? `Jupiter Lend vault ${v.vaultId}`, v.nftId === null ? short(v.position) : `#${v.nftId}`,
      amountOf(v.collateral), amountOf(v.debt), risk), translate(language, 'slot {0}', String(v.slot))].join(' · ');
  }
  const option = fact.marketId ? solanaLendingMarketOption(fact.marketId, 'supply') : null;
  return [translate(language, '{0}: {1} (no debt and no risk metric: Earn is never collateral)', option?.label ?? 'Jupiter Lend Earn', amountOf(v.underlying)),
    translate(language, 'slot {0}', String(v.slot))].join(' · ');
}
const NOTICE: Readonly<Record<string, string>> = Object.freeze({
  KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY: 'Kamino Lend: only Main Market obligations FloFi can manage were searched; other obligations may exist.',
  JUPITER_LEND_VAULT_DISCOVERY_UNAVAILABLE: 'Jupiter Lend: vault positions could not be searched here; Earn deposits are shown.' });
function noticeLine(notice: { readonly protocol: string; readonly reason: string; readonly position: string | null }, language: Language): string {
  const known = NOTICE[notice.reason];
  if (known) return translate(language, known);
  return notice.position ? translate(language, '{0}: position {1} is not shown ({2}).', protocolLabel(notice.protocol), short(notice.position), notice.reason)
    : translate(language, '{0}: partial or unavailable ({1}).', protocolLabel(notice.protocol), notice.reason);
}
/** The deterministic answer to "show my lending positions on Solana": protocol-native metrics, partial coverage stated, nothing estimated. */
export function lendingPositionsAnswer(read: LendingPositionsRead, language: Language): string {
  const lines = read.positions.length ? [translate(language, 'Your lending positions on Solana (connected wallet):'), ...read.positions.map(fact => `- ${positionLine(fact, language)}`)]
    : [read.complete ? translate(language, 'No Kamino Lend or Jupiter Lend positions were found for your connected Solana wallet.')
      : translate(language, 'No Kamino Lend or Jupiter Lend positions were found where FloFi could read; coverage is partial:')];
  const mocked = Object.values(read.provenance ?? {}).includes('MOCKED') ? [translate(language, 'MOCKED data (loopback harness), not a mainnet read.')] : [];
  const fresh = Object.entries(read.observedAt ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([protocol, at]) => translate(language, '{0} read at {1}.', protocolLabel(protocol), at));
  return [...lines, ...read.notices.map(notice => `- ${noticeLine(notice, language)}`), ...fresh, ...mocked,
    translate(language, 'Risk is shown in each protocol\'s own terms; FloFi shows no Aave-style health factor for them.')].join('\n');
}
export const LENDING_UNSUPPORTED: Readonly<Record<'LEVERAGE' | 'MIGRATION' | 'AUTOMATION', string>> = Object.freeze({
  LEVERAGE: 'FloFi does not offer leveraged lending, Multiply or loops on Kamino Lend or Jupiter Lend. You can Supply, Borrow, Repay and Withdraw as separate steps you review.',
  MIGRATION: 'FloFi does not move or refinance a position between lending protocols. You can repay and withdraw on one protocol, then supply and borrow on the other, each as its own reviewed step.',
  AUTOMATION: 'Lending on Kamino Lend and Jupiter Lend is not automated in FloFi. You can Supply, Borrow, Repay or Withdraw now, reviewed and signed by your wallet.' });
export const lendingUnsupportedText = (reason: keyof typeof LENDING_UNSUPPORTED, language: Language): string => translate(language, LENDING_UNSUPPORTED[reason]);
export const lendingReadUnavailableText = (language: Language): string =>
  translate(language, 'FloFi cannot read Kamino Lend or Jupiter Lend data here. Open FloFi with your Solana wallet connected to see it.');
export const lendingOwnerRequiredText = (language: Language): string =>
  translate(language, 'Connect your Solana wallet to read your Kamino Lend and Jupiter Lend positions.');
/** A chat channel reads positions only for the Solana wallet the owner linked to the conversation. */
export const lendingLinkRequiredText = (language: Language): string =>
  translate(language, 'This chat is not linked to a Solana wallet, so FloFi cannot read your Kamino Lend and Jupiter Lend positions here. See them on the FloFi Dashboard, or link this chat to your Solana wallet (FloFi Automations → Notifications) and ask again.');

// ---------------------------------------------------------------------------------------------------------------- positions → amounts
/** One manageable debt or deposit of the owner's positions, in a pinned market, with the explicit position it belongs to. */
export type LendingHolding = { readonly protocol: SolanaLendingProtocolId; readonly marketId: string; readonly position: string | null; readonly symbol: string;
  readonly decimals: number; readonly amount: string; readonly label: string };
/** Debts (repay) or withdrawable deposits (withdraw) of the owner's manageable positions, optionally of one protocol and asset. */
export function lendingHoldings(read: LendingPositionsRead, action: 'repay' | 'withdraw', protocol?: SolanaLendingProtocolId, symbol?: string): readonly LendingHolding[] {
  const out: LendingHolding[] = [];
  for (const fact of read.positions) {
    if (!fact.manageable || (protocol && fact.protocol !== protocol)) continue;
    const v = fact.view;
    if (v.model === 'KAMINO_OBLIGATION') for (const token of action === 'repay' ? v.borrows : v.deposits) {
      const market = kaminoMarketOf(token.reserve);
      if (market && token.amount !== '0') out.push({ protocol: 'kamino-lend', marketId: market.id, position: v.obligation, symbol: token.symbol ?? '', decimals: token.decimals,
        amount: token.amount, label: market.label });
    }
    else if (v.model === 'JUPITER_VAULT' && fact.marketId) {
      const token = action === 'repay' ? v.debt : v.collateral, option = solanaLendingMarketOption(fact.marketId, action);
      if (option && token.amount !== '0' && v.position) out.push({ protocol: 'jupiter-lend', marketId: fact.marketId, position: v.position, symbol: token.symbol ?? option.asset.symbol,
        decimals: token.decimals, amount: token.amount, label: option.label });
    } else if (v.model === 'JUPITER_EARN' && action === 'withdraw' && fact.marketId && v.underlying.amount !== '0') {
      const option = solanaLendingMarketOption(fact.marketId, 'withdraw');
      if (option) out.push({ protocol: 'jupiter-lend', marketId: fact.marketId, position: null, symbol: option.asset.symbol, decimals: v.underlying.decimals,
        amount: v.underlying.amount, label: option.label });
    }
  }
  return out.filter(holding => !symbol || holding.symbol === symbol.toUpperCase());
}
/**
 * The amount a holding gives for a form: HALF of the current amount rounded down; FULL Repay: the ceiling FloFi proposes (twice the protocol's
 * minimum headroom, `solanaLendingFullRepayCeiling`), the most the wallet spends; FULL Withdraw: the expected amount (the position's whole deposit).
 * Raw units in, the market asset's decimal amount out.
 */
export function holdingAmount(holding: LendingHolding, action: 'repay' | 'withdraw', form: 'HALF' | 'FULL'): string {
  const raw = BigInt(holding.amount);
  if (form === 'HALF') { const half = raw / 2n; if (half <= 0n) throw new Error('SOLANA_LENDING_AMOUNT_TOO_SMALL'); return formatTokenAmount(half.toString(), holding.decimals); }
  return formatTokenAmount((action === 'repay' ? solanaLendingFullRepayCeiling(holding.protocol, raw) : raw).toString(), holding.decimals);
}
/** A short option label for a holding ("USDC · Kamino Main Market · USDC · 50 owed"). */
export const holdingOption = (holding: LendingHolding, action: 'repay' | 'withdraw', language: Language): string =>
  translate(language, action === 'repay' ? '{0} owed on {1} ({2})' : '{0} supplied on {1} ({2})', `${formatTokenAmount(holding.amount, holding.decimals)} ${holding.symbol}`,
    holding.label, protocolLabel(holding.protocol));
/** The owner's SOL collateral positions FloFi can borrow against: a Kamino Lend obligation with SOL supplied, or a Jupiter Lend vault with SOL collateral. */
export function solCollateralPositions(read: LendingPositionsRead, debtSymbol: string): readonly { readonly protocol: SolanaLendingProtocolId; readonly marketId: string;
  readonly position: string; readonly label: string }[] {
  const out: { protocol: SolanaLendingProtocolId; marketId: string; position: string; label: string }[] = [];
  for (const fact of read.positions) {
    if (!fact.manageable) continue;
    const v = fact.view;
    if (v.model === 'KAMINO_OBLIGATION' && v.deposits.some(token => token.symbol === 'SOL' && token.amount !== '0')) {
      const market = solanaLendingMarketOptions('kamino-lend', 'borrow').find(option => option.asset.symbol === debtSymbol);
      if (market) out.push({ protocol: 'kamino-lend', marketId: market.marketId, position: v.obligation, label: market.label });
    } else if (v.model === 'JUPITER_VAULT' && fact.marketId && v.position && v.collateral.symbol === 'SOL' && v.collateral.amount !== '0') {
      const option: SolanaLendingMarketOption | null = solanaLendingMarketOption(fact.marketId, 'borrow');
      if (option && option.asset.symbol === debtSymbol) out.push({ protocol: 'jupiter-lend', marketId: fact.marketId, position: v.position, label: option.label });
    }
  }
  return out;
}
/** Whether facts hold a positions read for this owner (or why it is unavailable). */
export const positionsFor = (facts: CopilotLendingFacts | undefined, owner: string | null): CopilotLendingFacts['positions'] | null =>
  facts && owner && facts.owner === owner && facts.positions ? facts.positions : null;
