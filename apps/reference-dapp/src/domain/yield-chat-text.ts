// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B04, B06): what FloFi answers about yield markets, in the web chat (its cards and Markdown) and in Telegram (plain lines). One reading, one set of
 * figures, two ways to write them.
 *
 *  - Figures and short labels, and nothing that explains FloFi. Every answer names its source and its time once; what could not be read is named. A missing figure is "not known", never zero.
 *  - A list has one stated order, and a higher rate is never called the best or the safer one. A market FloFi can act on carries no note; one it cannot act on says why, wherever it is shown.
 *  - Names a provider wrote are data: bounded, inert and escaped. They are shown to the person and never kept for a model (`YIELD_RECALL` holds market ids alone).
 *  - What the person's own assets could earn is computed here, from the snapshot the surface read, and is theirs alone: a model is told that it was shown.
 *
 * Pure: no read, wallet, clock or model. English keys; Portuguese in `i18n/pt-yield-chat.ts`, and the words MCP shares in `yield-text.ts`.
 */
import { translate } from '../i18n/translate.ts';
import { visualFence, visualLabel, type Visual, type VisualFigure } from './copilot-visuals.ts';
import { markdownText, shownInert } from './market-intelligence-chat.ts';
import { lines, paragraph, title, type Piece, type PortfolioReport } from './portfolio-chat.ts';
import { STABLECOINS } from './portfolio-intent.ts';
import { centsText, signedCents } from './portfolio-intelligence.ts';
import { moneyText, networkName } from './portfolio-snapshot-text.ts';
import { formatObservedAt, shortAddress } from './wallet-portfolio.ts';
import { compareWithPortfolio, crossNetworkAsset, protocolKey, yieldFlags, type EarningHolding, type IdleHolding, type YieldAlternative } from './yield-comparison.ts';
import { heldProtocolIds, intoProtocolIds, readByFloFi, TAKEN_AS, YIELD_CARD_LIMITS, YIELD_FLOOR_USD, type YieldAnswer, type YieldContext, type YieldIntent, type YieldScope } from './yield-chat.ts';
import { compareDecimals, protocolNameOf, subtractDecimals, type YieldCategory, type YieldExecution, type YieldMarket, type YieldPoint, type YieldSourceStatus } from './yield-market.ts';
import { emptyWords, executionView, mockedOf, noSource, nothingRead, oldList, partly, providerOn, ratePercent, testLine, transcriptMarketId, unreadMarkets, unreadParts, whyNotExecutable, YIELD_FLAG_WORDS, YIELD_PROVIDER, type Words, type YieldLanguage } from './yield-text.ts';

export type YieldPlace = 'WEB' | 'TELEGRAM';
/** An answer, and the markets it numbered or showed on their own, in its order. */
export type YieldText = { readonly text: string; readonly ids: readonly string[]; /** Its markets carry their numbers in the text. */ readonly numbered?: true };
/** Rows of one list: what a phone shows without losing the first one, and what one Telegram message holds. */
export const YIELD_ROWS: Readonly<Record<YieldPlace, number>> = Object.freeze({ WEB: 8, TELEGRAM: 6 });

// ── What a model may read of it ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const inOrder = (ids: readonly string[], max: number) => ids.slice(0, max).map((id, index) => `${index + 1}. ${transcriptMarketId(id)}`).join('; ');
/**
 * What the conversation's transcript keeps of an answer. For public markets, their ids in the order shown, so a model can ask FloFi's tools about "the second": an id is FloFi's own or a
 * number, never a name a provider wrote. For the person's own assets, that it was shown and nothing else.
 */
export const YIELD_RECALL = Object.freeze({
  LIST: (ids: readonly string[]): string => `Flofi listed yield markets with their rates now. The figures are not repeated here: read them again with a tool. Market ids in the order shown: ${inOrder(ids, 7)}.`,
  COMPARED: (ids: readonly string[]): string => `Flofi compared yield markets side by side with their rates now. Market ids: ${inOrder(ids, 7)}.`,
  MARKET: (id: string): string => `Flofi showed one yield market with its rate now. Market id: ${transcriptMarketId(id)}.`, HISTORY: (id: string): string => `Flofi showed the rate history of one yield market. Market id: ${transcriptMarketId(id)}.`,
  HISTORIES: (ids: readonly string[]): string => `Flofi showed the rate history of several yield markets. Market ids in the order shown: ${inOrder(ids, 7)}.`,
  HOLDINGS: 'Flofi showed the user, privately, where their own assets could earn. Its contents are private and are not repeated here.',
  // The markets of that answer are the ones that take what the person holds, so an id of one says what they hold.
  HOLDINGS_MARKET: 'Flofi showed the user more about markets of that private answer. Which ones they were is private and is not repeated here.', NOTHING: 'Flofi said which yield markets it could not show.', STOPPED: 'Flofi said why it cannot prepare a deposit in that market. Nothing was proposed.' } as const);

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Writer = { readonly language: YieldLanguage; readonly place: YieldPlace; readonly t: (text: string, ...values: readonly string[]) => string; readonly say: (words: Words) => string };
const writer = (language: YieldLanguage, place: YieldPlace): Writer => ({ language, place, t: (text, ...values) => values.length ? translate(language, text, ...values) : translate(language, text), say: words => words[language] });
const written = (w: Writer, pieces: readonly Piece[]): string => pieces.map(piece => w.place === 'WEB' ? piece.rich : piece.plain).filter(Boolean).join('\n\n');
const visual = (block: Visual, plain: string): Piece => ({ rich: visualFence(block) ?? plain.split('\n').map(markdownText).join('  \n'), plain });
const percent = (w: Writer, value: string | null): string => ratePercent(value, w.language) ?? w.t('rate not known');
const apyText = (w: Writer, value: string | null): string => value === null ? w.t('rate not known') : `${percent(w, value)} APY`;
/** A market's size: rounded, because nobody needs its cents and its source counts it another way. */
const sizeText = (w: Writer, usd: string) => new Intl.NumberFormat(w.language === 'PT' ? 'pt-BR' : 'en-US', { style: 'currency', currency: 'USD', notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(Number(usd));
const sizeOf = (w: Writer, market: YieldMarket): string[] => market.tvlUsd !== null && market.tvlBasis ? [w.t(BASIS[market.tvlBasis], sizeText(w, market.tvlUsd))] : [];
const BASIS = { SUPPLIED: '{0} supplied', AVAILABLE_LIQUIDITY: '{0} available to withdraw', POOL: '{0} in the pool' } as const, BASIS_LABEL = { SUPPLIED: 'Total supplied', AVAILABLE_LIQUIDITY: 'Available to withdraw', POOL: 'In the pool' } as const;
const KIND: Readonly<Record<YieldCategory, string>> = { LENDING: 'Lending', LIQUIDITY: 'Liquidity pool', STAKING: 'Staking', VAULT: 'Vault', OTHER: 'Other market' };
const when = (w: Writer, iso: string | null) => formatObservedAt(iso, w.language) ?? w.t('at a time it does not state');
const positive = (value: string | null | undefined): value is string => compareDecimals(value, '0') === 1;
/** The rewards that are inside a market's rate; what its provider states apart from it is another figure (`apart`). */
const rewardsInside = (market: YieldMarket) => market.source === 'FLOFI_ONCHAIN' ? subtractDecimals(market.apy, market.apyBase) : market.apyReward;
const rewardsApart = (market: YieldMarket) => market.source === 'FLOFI_ONCHAIN' ? market.enrichment?.apyReward ?? null : null;
/** What a rate is made of, where that is more than the rate itself. */
function madeOf(w: Writer, market: YieldMarket): string[] {
  const reward = rewardsInside(market), apart = rewardsApart(market);
  return [...market.apyBase !== null && positive(reward) ? [w.t('base {0} + rewards {1}', percent(w, market.apyBase), percent(w, reward))] : market.apyBase === null || market.apy === null || compareDecimals(market.apy, market.apyBase) === 0 ? [] : [w.t('base {0}', percent(w, market.apyBase))],
    ...positive(apart) ? [w.t('{0} more in rewards (DefiLlama)', percent(w, apart))] : [], ...market.apyMean30d !== null ? [w.t('30-day mean {0}', percent(w, market.apyMean30d))] : []];
}
/** What makes a rate less comparable. Rewards are told by their own figure where the source states both (`madeOf`). */
const flagsOf = (w: Writer, market: YieldMarket): string[] => yieldFlags(market).flatMap(flag => { const words = flag === 'REWARD_SHARE' && market.apyBase !== null && positive(rewardsInside(market)) ? null : YIELD_FLAG_WORDS[flag]; return words ? [w.say(words)] : []; });
/** Why FloFi cannot prepare a deposit in it; nothing when it can, which its button already says. */
const cannot = (w: Writer, execution: YieldExecution): string[] => execution.kind === 'EXECUTABLE' ? [] : [w.say(executionView(execution).words)];
/** Lending is what every list holds unless something else was asked for, so only another kind is named. */
const kindOf = (w: Writer, market: YieldMarket): string[] => market.category === 'LENDING' ? [] : [w.t(KIND[market.category])];
const nameOf = (market: YieldMarket) => [shownInert(market.symbol, 40) ?? '?', shownInert(market.protocolName, 40) ?? protocolNameOf(market.protocol), networkName(market.network)].join(' · ');
/** Each market's name, told apart where two would read the same: by the note its source gives it, and by its id when that is the same too. */
function namesOf(markets: readonly YieldMarket[]): ReadonlyMap<string, string> {
  const noted = markets.map(market => ({ market, name: `${nameOf(market)}${market.source === 'DEFILLAMA' || market.note === 'Earn' ? noteOf(market) : ''}` })), count = (name: string) => noted.filter(item => item.name === name).length;
  return new Map(noted.map(({ market, name }) => [market.id, count(name) > 1 && market.providerId ? `${name} #${market.providerId.slice(-4)}` : name]));
}
const noteOf = (market: YieldMarket) => { const note = shownInert(market.note, 40); return note ? ` (${note})` : ''; };
/** The button that prepares a deposit: the sentence FloFi's own grammar reads, or its Portuguese form (`depositRequested`). A pool's button names the pair, and FloFi asks for its two amounts. */
export function yieldActionLabel(execution: YieldExecution, language: YieldLanguage): string | null {
  if (execution.kind !== 'EXECUTABLE') return null;
  if (language !== 'PT') return execution.request;
  const match = /^Supply (\S+) to (.+?) on (.+)$/.exec(execution.request), pool = match ? null : /^Add liquidity (\S+) and (\S+) on (.+?)(?: fee ([0-9.]+)%)?$/.exec(execution.request);
  return match ? `Depositar ${match[1]} na ${match[2]} na rede ${match[3]}` : pool ? `Adicionar liquidez ${pool[1]} e ${pool[2]} na rede ${pool[3]}${pool[4] ? `, taxa ${pool[4].replace('.', ',')}%` : ''}` : execution.request;
}
type Action = { readonly label: string; readonly kind: 'compare' | 'research' | 'workflow' };
/** Quick actions, on the web only: Telegram numbers its buttons, and a number there means a market of the list. */
const actions = (items: readonly Action[]): Piece[] => { const block = items.length ? visualFence({ type: 'actions', items: items.slice(0, 4) }) : null; return block ? [{ rich: block, plain: '' }] : []; };

// ── Around the figures ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const scopeText = (w: Writer, scope: YieldScope): string => [...(scope.networks ?? []).map(networkName), ...scope.protocols ?? [], ...(scope.protocols?.length ? [] : scope.categories ?? []).map(category => w.t(KIND[category]))].map(item => ` · ${item}`).join('');
const assetsText = (w: Writer, scope: YieldScope): string => (scope.assets ?? []).map(symbol => symbol === STABLECOINS ? w.t('stablecoins') : symbol === 'BTC' ? 'Bitcoin' : symbol).join(w.t(' or '));
/** What could not be read of `asked`, by its name, then each source with the time of its oldest rate shown. The provider is credited by name while its figures are shown. */
function sourcePieces(w: Writer, shown: readonly YieldMarket[], sources: readonly YieldSourceStatus[], asked: readonly YieldSourceStatus[] = sources): Piece[] {
  const oldest = (times: readonly string[]) => [...times].sort()[0], chain = oldest(shown.filter(market => market.source === 'FLOFI_ONCHAIN').map(market => market.observedAt ?? market.retrievedAt));
  const provider = oldest(shown.flatMap(market => market.source === 'DEFILLAMA' ? [market.retrievedAt] : market.enrichment ? [market.enrichment.retrievedAt] : []));
  return [...unreadPieces(w, asked), ...chain ? [paragraph(w.t('Read on chain · {0}', when(w, chain)))] : [], ...provider ? [credit(w, provider, oldList(sources))] : []];
}
const unreadPieces = (w: Writer, sources: readonly YieldSourceStatus[]): Piece[] => unreadParts(sources).map(({ part, names }) => paragraph(!names.length ? w.t('Some markets could not be read now.') : w.t(part ? 'Read in part: {0}.' : 'Could not be read now: {0}.', names.join(', '))));
const credit = (w: Writer, at: string, old: boolean): Piece => { const said = `${w.t('Source: DefiLlama')} · ${when(w, at)}${old ? ` · ${w.t('not refreshed')}` : ''}`; return { rich: said, plain: said }; };
const testPieces = (w: Writer, markets: readonly YieldMarket[]): Piece[] => testLine(mockedOf(markets)).map(line => paragraph(w.say(line)));
/** What a question about an asset with no market of its own is answered with instead, said before the list. */
function takenPieces(w: Writer, scope: YieldScope, markets: readonly YieldMarket[]): Piece[] {
  const native = (symbol: string) => markets.some(market => market.tokens.some(token => token.address === null && token.symbol === symbol));
  return (scope.assets ?? []).flatMap(symbol => symbol === 'ETH' && !native('ETH') ? [paragraph(w.t('These markets take WETH, not ETH.'))]
    : symbol === 'BTC' ? [paragraph(w.t('These markets take wrapped Bitcoin, not native BTC.'))] : []);
}

// ── A list ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function itemOf(w: Writer, market: YieldMarket, name: string, number: number): Piece {
  const details = [[...kindOf(w, market), ...madeOf(w, market), ...sizeOf(w, market), ...flagsOf(w, market), ...market.source === 'DEFILLAMA' ? [YIELD_PROVIDER.provider] : []].join(' · '), ...cannot(w, market.execution)].filter(Boolean);
  return { rich: `${number}. **${markdownText(name)}**: **${markdownText(apyText(w, market.apy))}**\n${details.map(line => `   - ${markdownText(line)}`).join('\n')}`, plain: `${number}. ${name}: ${apyText(w, market.apy)}\n${details.map(line => `   ${line}`).join('\n')}` };
}
const joined = (items: readonly Piece[], between = '\n'): Piece[] => items.length ? [{ rich: items.map(item => item.rich).join(between), plain: items.map(item => item.plain).join('\n') }] : [];
const ORDINAL = { EN: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'], PT: ['primeiro', 'segundo', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo'] } as const;
/** How to go on from the list where there are no buttons, with a deposit only in a market of it that takes one. */
function hintText(w: Writer, shown: readonly YieldMarket[]): string {
  const at = shown.findIndex(market => market.execution.kind === 'EXECUTABLE' && market.execution.action === 'supply'), place = at < 0 ? undefined : ORDINAL[w.language][at];
  return place ? w.t('Go on with "tell me about the 2nd" or "deposit 10 {0} in the {1}".', shown[at]!.tokens[0]?.symbol ?? 'USDC', place) : w.t('Go on with "tell me about the 2nd" or "compare the first two".');
}
/** `bare`: the list alone, for the card under a model's words, which already said what was asked. */
export function yieldListText(scope: YieldScope, answer: YieldAnswer, language: YieldLanguage, place: YieldPlace, options: { readonly rows?: number; readonly which?: true; readonly bare?: true } = {}): YieldText {
  const w = writer(language, place), { markets: found, sources, total } = answer.markets, rows = found.slice(0, options.rows ?? YIELD_ROWS[place]), assets = assetsText(w, scope), on = providerOn(sources);
  // BUILD-FLOFI-PRODUCT-FIX-010 (P06): of the markets shown, the ones FloFi prepares a deposit in come first and the ones only to research after them, each kind still in the order asked for.
  const ready = rows.filter(market => market.execution.kind === 'EXECUTABLE'), research = rows.filter(market => market.execution.kind !== 'EXECUTABLE'), shown = [...ready, ...research], names = namesOf(shown), apart = ready.length > 0 && research.length > 0;
  if (!shown.length) return { text: written(w, nothingFound(w, scope, sources)), ids: [] };
  const best = scope.sort === 'TVL', order = w.t(best ? 'Largest first. Larger is not safer.' : 'Highest APY first. Higher is not safer.'), unusual = !best && shown.some(market => market.outlier) ? ` ${w.t('Unusual rates come last.')}` : '';
  const executable = shown.filter(market => market.execution.kind === 'EXECUTABLE'), about = place === 'WEB' || shown.length < 2 ? null : hintText(w, shown);
  const pieces: Piece[] = [title(options.which ? w.t('Which of these markets?') : assets ? w.t('Where {0} can earn{1}', assets, scopeText(w, scope)) : w.t('Yield markets{0}', scopeText(w, scope))), ...testPieces(w, shown), ...takenPieces(w, scope, shown), paragraph(order + unusual), ...apart ? [paragraph(w.t('FloFi prepares the deposit:'))] : [], ...joined((apart ? ready : shown).map((market, index) => itemOf(w, market, names.get(market.id)!, index + 1))),
    ...apart ? [paragraph(w.t('Only to research:')), ...joined(research.map((market, index) => itemOf(w, market, names.get(market.id)!, ready.length + index + 1)))] : [],
    ...total > shown.length ? [paragraph(w.t('Showing {0} of {1}', String(shown.length), String(total)))] : [], ...on ? [paragraph(w.t(!scope.categories?.length && !scope.protocols?.length ? 'Not listed: pools and markets under {0}' : 'Not listed: markets under {0}', sizeText(w, YIELD_FLOOR_USD)))] : [], ...sourcePieces(w, shown, sources), ...about && !options.bare ? [paragraph(about)] : [],
    ...options.bare ? [] : actions([...executable.slice(0, 2).flatMap(market => { const label = yieldActionLabel(market.execution, language); return label ? [{ label, kind: 'workflow' as const }] : []; }), ...shown.length > 1 ? [{ label: w.t('Compare the first two'), kind: 'compare' as const }] : []])];
  return { text: written(w, pieces), ids: shown.map(market => market.id), numbered: true };
}
/** What an absence means here: another protocol may well have one. */
const READS = 'FloFi reads Aave V3, Kamino Lend and Jupiter Lend.';
/** Whether small markets of the provider could be what a question missed: FloFi's own are listed whatever their size. */
const floorApplies = (scope: YieldScope, sources: readonly YieldSourceStatus[]) => providerOn(sources) && !(scope.protocols?.length && scope.protocols.every(readByFloFi));
function nothingFound(w: Writer, scope: YieldScope, sources: readonly YieldSourceStatus[]): Piece[] {
  if (noSource(sources)) return [paragraph(w.t('No yield market is available here now.'))];
  if (nothingRead(sources)) return [paragraph(w.t('Yield markets could not be read now. Ask again in a moment.'))];
  const assets = assetsText(w, scope);
  return [title(assets ? w.t('No market for {0} was found{1}', assets, scopeText(w, scope)) : w.t('No yield market was found{0}', scopeText(w, scope))), ...partly(sources) ? [paragraph(w.say(emptyWords(false)))] : [], ...unreadPieces(w, sources), ...floorApplies(scope, sources) ? [paragraph(w.t('Not listed: markets under {0}', sizeText(w, YIELD_FLOOR_USD)))] : [], ...providerOn(sources) ? [] : [paragraph(w.t(READS))]];
}

// ── Side by side ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const figure = (value: string | null | undefined): number | null => value === null || value === undefined ? null : Number(value);
/**
 * `asked`: how many markets were named; `absent`: the protocols named with none. What was not found is said, and nothing is put in its place. `assumed`: the asset read when none was named.
 * More than four do not fit side by side, and one has nothing beside it: those are a list, with the same things said.
 */
export function yieldComparisonText(answer: YieldAnswer, language: YieldLanguage, place: YieldPlace, options: { readonly asked?: number; readonly assumed?: string; readonly absent?: readonly string[]; readonly bare?: true } = {}): YieldText {
  const w = writer(language, place), { markets, sources, total } = answer.markets, names = namesOf(markets), ids = markets.map(market => market.id), missing = (options.asked ?? markets.length) - markets.length;
  const before = [...options.assumed ? [paragraph(w.t('Compared for {0}', options.assumed))] : [], ...absentPieces(w, options.absent ?? [], sources)], more = total > markets.length ? [w.t('Showing {0} of {1}', String(markets.length), String(total))] : [];
  if (markets.length < 2 || markets.length > 4) { const list = yieldListText({}, answer, language, place, { rows: Math.max(markets.length, 1), ...options.bare ? { bare: true as const } : {} }); return { ...list, text: [written(w, before), list.text].filter(Boolean).join('\n\n') }; }
  const row = (label: string, format: 'percent' | 'usd', values: readonly (number | null)[]) => values.some(value => value !== null) ? [{ label, format, values }] : [];
  const rows = [...row('APY', 'percent', markets.map(market => figure(market.apy))), ...markets.some(market => madeOf(w, market).length) ? row(w.t('Base rate'), 'percent', markets.map(market => figure(market.apyBase))) : [], ...markets.some(market => positive(rewardsInside(market))) ? row(w.t('Rewards in the rate'), 'percent', markets.map(market => figure(rewardsInside(market)))) : [],
    ...row(w.t('30-day mean'), 'percent', markets.map(market => figure(market.apyMean30d))), ...(['SUPPLIED', 'AVAILABLE_LIQUIDITY', 'POOL'] as const).flatMap(basis => row(w.t(BASIS_LABEL[basis]), 'usd', markets.map(market => market.tvlBasis === basis ? figure(market.tvlUsd) : null)))];
  const label = (market: YieldMarket) => visualLabel(names.get(market.id), 60) ?? '?', plain = markets.map(market => `${names.get(market.id)}: ${[apyText(w, market.apy), ...madeOf(w, market), ...sizeOf(w, market)].join(' · ')}`).join('\n');
  const heading = w.t('{0} markets side by side', String(markets.length)), card = visualFence({ type: 'comparison', language, title: heading, columns: markets.map(market => ({ title: label(market), protocol: visualLabel(market.protocolName, 30)! })), rows });
  const executable = markets.flatMap(market => { const said = yieldActionLabel(market.execution, language); return said ? [{ label: said, kind: 'workflow' as const }] : []; });
  return { ids, text: written(w, [card ? { rich: '', plain: heading } : title(heading), ...before, ...testPieces(w, markets), { rich: card ?? plain.split('\n').map(markdownText).join('  \n'), plain },
    ...lines(markets.flatMap(market => { const said = [...kindOf(w, market), ...flagsOf(w, market), ...cannot(w, market.execution)]; return said.length ? [`${names.get(market.id)}: ${said.join(' · ')}`] : []; })),
    ...[...more, ...missing > 0 ? [w.t(partly(sources) ? 'Not read now: {0}' : 'Not found: {0}', String(missing))] : [], w.t('A higher rate is not a safer one.')].map(paragraph), ...sourcePieces(w, markets, sources), ...options.bare ? [] : actions(executable.slice(0, 3))]) };
}

/** The protocols a comparison named and found no market of, with the size below which the provider's are left out: "none" would be a claim about markets FloFi did not list. */
function absentPieces(w: Writer, absent: readonly string[], sources: readonly YieldSourceStatus[]): Piece[] {
  const on = providerOn(sources), own = absent.filter(name => !on || readByFloFi(name)), others = absent.filter(name => !own.includes(name));
  return [...own.length ? [paragraph([w.t('No market of {0} was found here.', own.join(', ')), ...on ? [] : [w.t(READS)]].join(' '))] : [], ...others.length ? [paragraph(w.t('No market of {0} with {1} or more in it was found here.', others.join(', '), sizeText(w, YIELD_FLOOR_USD)))] : []];
}

// ── One market ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function marketPieces(w: Writer, market: YieldMarket, sources: readonly YieldSourceStatus[]): Piece[] {
  const name = namesOf([market]).get(market.id)!, reward = rewardsInside(market), items: VisualFigure[] = [{ label: w.t('APY now'), value: figure(market.apy), format: 'percent' }, ...market.apyBase !== null && (market.apy === null || compareDecimals(market.apy, market.apyBase) !== 0) ? [{ label: w.t('Base rate'), value: figure(market.apyBase), format: 'percent' as const }] : [],
    ...reward !== null && compareDecimals(reward, '0') !== 0 ? [{ label: w.t('Rewards in the rate'), value: figure(reward), format: 'percent' as const }] : [], ...market.apyMean30d !== null ? [{ label: w.t('30-day mean'), value: figure(market.apyMean30d), format: 'percent' as const }] : [],
    ...market.borrowApy !== null ? [{ label: w.t('Borrow rate'), value: figure(market.borrowApy), format: 'percent' as const }] : [], { label: w.t(market.tvlBasis ? BASIS_LABEL[market.tvlBasis] : 'Size'), value: figure(market.tvlUsd), format: 'usd' }];
  const plain = [name, `${w.t('APY now')}: ${apyText(w, market.apy)}`, [...kindOf(w, market), ...madeOf(w, market)].join(' · '), ...market.borrowApy !== null ? [`${w.t('Borrow rate')}: ${percent(w, market.borrowApy)}`] : [], market.tvlUsd !== null && market.tvlBasis ? w.t(BASIS[market.tvlBasis], sizeText(w, market.tvlUsd)) : w.t('Size not known')].filter(Boolean).join('\n');
  const apart = rewardsApart(market), second = market.enrichment;
  return [visual({ type: 'card', language: w.language, title: visualLabel(name, 80) ?? 'FloFi', subtitle: w.t(KIND[market.category]), protocol: visualLabel(market.protocolName, 30)!, items }, plain), ...cannot(w, market.execution).map(paragraph),
    ...[...flagsOf(w, market).map(flag => flag[0]!.toUpperCase() + flag.slice(1)), ...positive(apart) ? [w.t('{0} more in rewards (DefiLlama)', percent(w, apart))] : [], ...market.ilRisk ? [w.t('A deposit here can lose value against holding the two assets.')] : [],
      ...second?.apy ? [w.t('DefiLlama: {0}', apyText(w, second.apy))] : []].map(paragraph), ...sourcePieces(w, [market], sources)];
}
export function yieldMarketText(market: YieldMarket, answer: YieldAnswer, language: YieldLanguage, place: YieldPlace, options: { readonly bare?: true } = {}): YieldText {
  const w = writer(language, place), label = yieldActionLabel(market.execution, language);
  return { ids: [market.id], text: written(w, [...testPieces(w, [market]), ...marketPieces(w, market, answer.markets.sources), ...options.bare ? [] : actions([...label ? [{ label, kind: 'workflow' as const }] : [], ...providerOn(answer.markets.sources) ? [{ label: w.t('Show its rate history'), kind: 'research' as const }] : []])]) };
}

// ── Its history ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DAY = 86_400_000, POINTS = 60;
const dayOf = (at: string) => Math.floor(Date.parse(at) / DAY);
type Reading = { readonly at: string; readonly apy: string };
/** The readings a chart draws: one a day, or the last of each equal stretch when there are more days than points. `day` counts stretches, so one nobody read stays open. */
export function historyPoints(points: readonly YieldPoint[], max = POINTS): readonly (Reading & { readonly day: number })[] {
  const read = points.flatMap(({ at, apy }) => apy === null ? [] : [{ at, apy }]);
  if (!read.length) return [];
  const first = dayOf(read[0]!.at), step = Math.max(1, Math.ceil((dayOf(read.at(-1)!.at) - first + 1) / max)), kept = new Map<number, Reading>();
  for (const point of read) kept.set(Math.floor((dayOf(point.at) - first) / step), point);
  return [...kept].map(([day, point]) => ({ ...point, day }));
}
const dateText = (w: Writer, at: string, year: boolean) => new Intl.DateTimeFormat(w.language === 'PT' ? 'pt-BR' : 'en-US', w.language === 'PT' ? { day: '2-digit', month: '2-digit', ...year ? { year: 'numeric' } : {}, timeZone: 'UTC' } : { day: 'numeric', month: 'short', ...year ? { year: 'numeric' } : {}, timeZone: 'UTC' }).format(Date.parse(at));
const NO_HISTORY = { SOURCE_DISABLED: 'Rate history is not available.', SOURCE_UNAVAILABLE: 'Past rates could not be read now. Ask again in a moment.', HISTORY_UNAVAILABLE: 'No past rate for that period.', MARKET_UNKNOWN: 'That market was not found.' } as const;
export function yieldHistoryText(id: string, days: number, cut: boolean, answer: YieldAnswer, language: YieldLanguage, place: YieldPlace, options: { readonly bare?: true } = {}): YieldText {
  const w = writer(language, place), market = answer.markets.markets.find(item => item.id === id) ?? null, history = answer.history, sources = answer.markets.sources;
  if (!history?.ok) {
    const reason = history?.code ?? 'SOURCE_UNAVAILABLE', now = market ? marketPieces(w, market, sources) : [];
    return { ids: market ? [id] : [], text: written(w, [paragraph(w.t(market || reason !== 'HISTORY_UNAVAILABLE' ? NO_HISTORY[reason] : NO_HISTORY.SOURCE_UNAVAILABLE)), ...now]) };
  }
  const name = market ? namesOf([market]).get(id)! : w.t('this market'), read = historyPoints(history.points), year = days > 300, all = history.points.flatMap(point => point.apy === null ? [] : [{ at: point.at, apy: point.apy }]);
  const now = market?.source === 'FLOFI_ONCHAIN' && market.apy !== null ? [w.t('Now {0} · read on chain · {1}', apyText(w, market.apy), when(w, market.observedAt))] : [], after = [...now.map(paragraph), credit(w, history.retrievedAt, history.stale)];
  const heading = title(w.t('Rate of {0} over the last {1} days', name, String(days)));
  if (read.length < 2) return { ids: [id], text: written(w, [heading, paragraph(all.length ? w.t('One reading in that period: {0} on {1}.', apyText(w, all[0]!.apy), dateText(w, all[0]!.at, year)) : w.t(NO_HISTORY.HISTORY_UNAVAILABLE)), ...after]) };
  const lowest = all.reduce((a, b) => compareDecimals(b.apy, a.apy) === -1 ? b : a), highest = all.reduce((a, b) => compareDecimals(b.apy, a.apy) === 1 ? b : a), first = all[0]!, last = all.at(-1)!, change = subtractDecimals(last.apy, first.apy);
  const summary = w.t('From {0} on {1} to {2} on {3}: {4}. Lowest {5}, highest {6}.', percent(w, first.apy), dateText(w, first.at, year), percent(w, last.apy), dateText(w, last.at, year), pointsText(w, change), percent(w, lowest.apy), percent(w, highest.apy));
  // A chart that would not fit one block is drawn with fewer readings, never cut at its end.
  let fence: string | null = null;
  for (let max = POINTS; fence === null && max >= 10; max -= 10) fence = visualFence({ type: 'line', language, title: visualLabel(w.t('APY of {0}', name), 80)!, format: 'percent', points: historyPoints(history.points, max).map(point => ({ label: dateText(w, point.at, year), value: Number(point.apy), day: point.day })) });
  const missing = new Set(all.map(point => dayOf(point.at))).size < dayOf(last.at) - dayOf(first.at) + 1;
  return { ids: [id], text: written(w, [heading, ...market ? testPieces(w, [market]) : [], paragraph(summary), ...fence ? [{ rich: fence, plain: '' }] : [], ...[...missing ? [w.t('Some days have no reading.')] : [], ...cut ? [w.t('One year at most.')] : []].map(paragraph), ...after,
    ...options.bare ? [] : actions(market ? [{ execution: market.execution }].flatMap(({ execution }) => { const label = yieldActionLabel(execution, language); return label ? [{ label, kind: 'workflow' as const }] : []; }) : [])]) };
}
/** A difference between two rates, in percentage points, with its sign. */
function pointsText(w: Writer, value: string | null): string {
  if (value === null) return w.t('difference not known');
  const text = new Intl.NumberFormat(w.language === 'PT' ? 'pt-BR' : 'en', { maximumFractionDigits: 2 }).format(Math.abs(Number(value)));
  return w.t('{0} points', `${text === '0' ? '' : value.startsWith('-') ? '−' : '+'}${text}`);
}

// ── What the person's own assets could earn ─────────────────────────────────────────────────────────────────────────────────────────────
const HOLDINGS = { WEB: 5, TELEGRAM: 4 } as const, OPTIONS = 3;
const sum = (items: readonly IdleHolding[]): string => centsText(items.reduce((total, item) => total + (signedCents(item.valueUsd) ?? 0n), 0n));
const signedMoney = (w: Writer, value: string) => `${(signedCents(value) ?? 0n) > 0n ? '+' : ''}${moneyText(value, w.language)}`;
const STABLES: ReadonlySet<string> = new Set(['USDC', 'USDT', 'DAI', 'USDS', 'GHO', 'PYUSD', 'USDE', 'USDC.E', 'USDBC', 'EURC', 'USDG', 'RLUSD', 'LUSD', 'FRAX', 'CRVUSD']);
function ofAsset(item: Pick<IdleHolding, 'network' | 'symbol' | 'address'>, assets: readonly string[] | undefined): boolean {
  const symbol = item.symbol.toUpperCase();
  return !assets?.length || assets.some(asset => asset === STABLECOINS ? STABLES.has(symbol) || ['USDC', 'USDT'].includes(crossNetworkAsset(item.network, item.address) ?? '') : (TAKEN_AS[asset] ?? [asset]).some(name => name.toUpperCase() === symbol));
}
const protocolOf = (item: EarningHolding) => protocolNameOf(item.protocol);
/**
 * What the person holds beside the lending markets that take the same asset. `answer` holds every market FloFi registers, so the comparison never rests on a cut list, and is the same one
 * MCP makes. The figures are theirs: this text is shown to them and is never sent to a model.
 */
export function yieldHoldingsText(scope: YieldScope, report: PortfolioReport, answer: YieldAnswer, language: YieldLanguage, place: YieldPlace): YieldText {
  const w = writer(language, place), { markets, sources } = answer.markets, chain = sources.filter(source => source.source === 'FLOFI_ONCHAIN'), { snapshot } = report, held = heldProtocolIds(scope), into = intoProtocolIds(scope);
  if (noSource(chain) || nothingRead(chain)) return { text: written(w, nothingFound(w, {}, chain)), ids: [] };
  const mine = (item: Pick<IdleHolding, 'network' | 'symbol' | 'address'>) => ofAsset(item, scope.assets) && (!scope.networks?.length || scope.networks.includes(item.network)), fits = (item: YieldAlternative) => !into.length || into.includes(item.market.protocol);
  const compared = compareWithPortfolio(snapshot, markets, { alternatives: 20 }), idle = held.length ? [] : compared.idle.filter(mine).map(item => ({ ...item, alternatives: item.alternatives.filter(fits) })).filter(item => item.alternatives.length), resting = idle.filter(item => !item.earnsByItself), growing = idle.filter(item => item.earnsByItself);
  // A deposit is compared with the markets that state a higher rate, or whose difference is not known: a lower one answers nothing.
  const earning = scope.idle ? [] : compared.earning.filter(item => mine(item) && (!held.length || held.includes(item.protocol))).map(item => ({ ...item, alternatives: item.alternatives.filter(option => fits(option) && (option.differencePoints === null || positive(option.differencePoints))) }));
  const known = new Set(compared.idle.map(item => item.key)), unread = !partly(chain) || held.length ? [] : compareWithPortfolio(snapshot, [...markets.filter(market => market.apy !== null), ...unreadMarkets(answer.markets)]).idle.filter(item => !known.has(item.key) && mine(item));
  // What the person has and what the markets pay were read apart, and either one can be read in part.
  const all = !partly(chain), whole = snapshot.totals.complete && !report.omittedWallets, atLeast = (figure: string) => whole ? figure : w.t('at least {0}', figure), several = new Set(snapshot.rows.map(row => row.wallet)).size > 1, better = earning.filter(item => item.alternatives.length);
  const assets = assetsText(w, scope), heading = resting.length ? w.t('{0} idle could be earning', atLeast(moneyText(sum(resting), language))) : better.length ? w.t('Higher rates for what you have deposited')
    : earning.length ? w.t(all ? 'No higher rate for what you have deposited' : 'No higher rate among the markets read now') : growing.length ? w.t('Lending markets for tokens in your wallet')
    : unread.length ? w.t('Some markets could not be read now') : assets ? w.t('No {0} of yours has a lending market here', assets) : w.t('Nothing you hold has a lending market here');
  const ids: string[] = [], blocks: Piece[] = [], room = HOLDINGS[place], order = [...[...resting, ...growing].map(item => ({ item, earns: null })), ...better.map(item => ({ item, earns: item })), ...earning.filter(item => !item.alternatives.length).map(item => ({ item, earns: item }))], shown = order.slice(0, room);
  for (const { item, earns } of shown) {
    const what = [shownInert(item.symbol, 20) ?? '?', networkName(item.network), moneyText(item.valueUsd, language), ...several ? [shortAddress(snapshot.wallets[item.wallet]!.address)] : []].join(' · ');
    const now = earns ? w.t('in {0} at {1}', protocolOf(earns), apyText(w, earns.apy)) : w.t(item.earnsByItself ? 'in your wallet, own yield not counted' : 'idle');
    const said = [...earns?.backsDebt && item.alternatives.length ? [w.t('Backs a loan: moving it can lower your health factor.')] : [], ...earns && positive(earns.apyRewardApart) ? [w.t('{0} more in rewards (DefiLlama)', percent(w, earns.apyRewardApart))] : [],
      ...!item.alternatives.length && better.length + idle.length > 0 ? [w.t(all ? 'No higher rate now.' : 'No higher rate among the markets read now.')] : []];
    blocks.push({ rich: `**${markdownText(what)}**: ${markdownText(now)}${said.map(line => `  \n${markdownText(line)}`).join('')}`, plain: [`${what}: ${now}`, ...said].join('\n') });
    const options = item.alternatives.slice(0, OPTIONS).map(option => { ids.push(option.market.id); return optionOf(w, option, ids.length, earns !== null); });
    blocks.push(...joined(options));
  }
  const hidden = shown.reduce((total, { item }) => total + Math.max(0, item.alternatives.length - OPTIONS), 0), options = shown.flatMap(({ item }) => item.alternatives.slice(0, OPTIONS)), rated = markets.filter(market => options.some(option => option.market.id === market.id) || shown.some(({ earns }) => earns?.marketId === market.id));
  const left = compared.notCompared, figures = [...resting.length ? [{ label: w.t('Idle, with a market that takes it'), usd: sum(resting) }] : [], ...growing.length ? [{ label: w.t('Tokens that can have a yield of their own'), usd: sum(growing) }] : [], ...earning.length ? [{ label: w.t('Already earning'), usd: sum(earning) }] : []];
  const card = figures.length ? [{ rich: visualFence({ type: 'card', language, title: w.t('Your assets and the lending markets'), ...whole && all ? {} : { badge: { tone: 'partial', text: w.t('Partial') } }, items: figures.map(({ label, usd }): VisualFigure => ({ label, value: Number(usd), format: 'usd', exact: true })) }) ?? '', plain: figures.map(({ label, usd }) => `${label}: ${atLeast(moneyText(usd, language))}`).join('\n') }] : [];
  const ether = snapshot.rows.some(row => row.kind === 'LIQUID' && row.asset.address === null && row.asset.symbol === 'ETH' && positive(row.valueUsd) && (!scope.networks?.length || scope.networks.includes(row.network)));
  const small = snapshot.rows.filter(row => (row.kind === 'LIQUID' && !held.length || row.kind === 'SUPPLIED' && !scope.idle) && positive(row.valueUsd) && signedCents(row.valueUsd)! < 100n && mine({ network: row.network, symbol: row.asset.symbol, address: row.asset.address })
    && (!held.length || held.includes(protocolKey(row.protocol ?? '')))).length;
  const notes = [...options.length ? [w.t('Yearly figures are estimates at today\'s rates, before costs.')] : [], ...hidden ? [w.t('More markets: {0}', String(hidden))] : [], ...order.length > shown.length ? [w.t('More assets: {0}', String(order.length - shown.length))] : [],
    ...small ? [w.t('Under $1, not compared: {0}', String(small))] : [], ...!held.length && !scope.assets?.length && left.withoutMarket - unread.length > 0 ? [w.t('Without a lending market: {0}', String(left.withoutMarket - unread.length))] : [], ...scope.assets?.includes('ETH') || !scope.assets?.length && !held.length && ether ? [w.t('These markets take WETH, not ETH.')] : [],
    ...unread.length ? [w.t('Markets not read now for {0}', unread.map(item => `${shownInert(item.symbol, 20) ?? '?'} · ${networkName(item.network)}`).join(', '))] : [], ...left.liquidity && !scope.idle && !held.length ? [w.t('Liquidity positions are not compared.')] : [], ...whole ? [] : [w.t('Part of your portfolio is not included.')], ...rated.some(market => market.mocked) || snapshot.mocked ? testLine(true).map(w.say) : []];
  const executable = options.flatMap(option => { const label = yieldActionLabel(option.market.execution, language); return label ? [label] : []; });
  return { ids, text: written(w, [title(heading), ...card, ...blocks, ...lines(notes), ...sourcePieces(w, rated.map(market => market.enrichment && !positive(market.enrichment.apyReward) ? { ...market, enrichment: null } : market), sources, chain), ...actions([...new Set(executable)].slice(0, 2).map(label => ({ label, kind: 'workflow' as const })))]) };
}
/** `beside`: the asset already earns a rate, so the difference is another figure than the rate itself. */
function optionOf(w: Writer, option: YieldAlternative, number: number, beside: boolean): Piece {
  const { market } = option, name = `${shownInert(market.protocolName, 40) ?? '?'} · ${networkName(market.network)}`, details = [[...beside ? [pointsText(w, option.differencePoints)] : [], option.yearlyUsd === null ? w.t('a year not known') : w.t('about {0} a year', signedMoney(w, option.yearlyUsd)), ...madeOf(w, market), ...flagsOf(w, market), ...option.relation === 'NEEDS_BRIDGE' ? [w.t('needs a bridge')] : []].join(' · '),
    ...option.breakEven === 'KNOWN' && option.costs.totalUsd !== 'UNKNOWN' ? [w.t('Moving costs {0} · paid back in {1} days', moneyText(option.costs.totalUsd, w.language), String(option.breakEvenDays))] : [], ...cannot(w, market.execution)];
  return { rich: `${number}. **${markdownText(name)}**: **${markdownText(apyText(w, market.apy))}**\n${details.map(line => `   - ${markdownText(line)}`).join('\n')}`, plain: `${number}. ${name}: ${apyText(w, market.apy)}\n${details.map(line => `   ${line}`).join('\n')}` };
}

// ── When there is nothing to show ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** A read that did not answer, by its closed code. */
const FAILED: Readonly<Record<string, string>> = { YIELD_REQUEST_LIMITED: 'Too many market reads now. Ask again in a minute.', YIELD_HISTORY_NOT_ENABLED: NO_HISTORY.SOURCE_DISABLED, YIELD_MARKET_NOT_FOUND: 'That market was not found.', YIELD_NOT_ENABLED: 'No yield market is available here now.' };
export const yieldFailedText = (code: string, language: YieldLanguage): string => translate(language, FAILED[code] ?? 'Yield markets could not be read now. Ask again in a moment.');
/** In place of a rate a model wrote about a protocol without reading it. */
export const yieldUnsourcedText = (language: YieldLanguage): string => translate(language, 'That rate was not read, so it is not shown.');
/** A place in the list and a name that do not agree: which market is at that place, and nothing is chosen between the two. */
export function yieldOtherText(market: YieldMarket, position: number, language: YieldLanguage, prepared: boolean): string {
  const t = writer(language, 'WEB').t, said = t('Number {0} is {1}, not what you named. Which one?', String(position), namesOf([market]).get(market.id)!);
  return prepared ? `${said} ${t('Nothing was proposed.')}` : said;
}
/** What FloFi says without reading anything. */
export function yieldStoppedText(intent: Extract<YieldIntent, { readonly kind: 'NO_INTEGRATION' | 'NOT_LISTED' | 'UNREAD' | 'WHICH' }>, language: YieldLanguage): string {
  const t = writer(language, 'WEB').t;
  switch (intent.kind) {
    case 'NO_INTEGRATION': return t('FloFi has no integration with {0}. Deposits work in Aave V3, Kamino Lend and Jupiter Lend.', intent.protocol);
    case 'NOT_LISTED': return intent.protocol ? t('No market of {0} is in the last list.', intent.protocol) : intent.size === 0 ? t('Ask "where can I earn on USDC?" first.') : t('The last list has no number {0}: it has {1}.', String(intent.position), String(intent.size));
    case 'UNREAD': return t('No yield market on {0} here. Try Ethereum, Base, Arbitrum One or Solana.', intent.network);
    case 'WHICH': return t(intent.ask === 'HISTORY' ? 'Which market\'s history? For example: "history of the USDC rate on Aave Base".' : 'Which market? Say its number, or its asset, protocol and network.');
  }
}
export const yieldUnreadText = (language: YieldLanguage): string => translate(language, 'That market could not be read now. Ask again in a moment.');
/** Why no deposit is prepared in a market the person chose; null when FloFi can prepare it. `asset`: the one they named. */
export function yieldRefusedText(market: YieldMarket | null, asset: string | null, language: YieldLanguage): string | null {
  const t = writer(language, 'WEB').t;
  if (!market) return t('That market could not be read now. Ask again in a moment.');
  const name = namesOf([market]).get(market.id)!, why = whyNotExecutable(market.execution);
  if (why) return market.execution.kind === 'CLOSED_NOW' ? t('{0} takes no deposit now: {1}.', name, why[language]) : t('{0} is for research only: {1}.', name, why[language]);
  if (asset && market.category !== 'LIQUIDITY' && !market.tokens.some(token => token.symbol?.toUpperCase() === asset)) return t('{0} takes {1}, not {2}.', name, market.tokens[0]?.symbol ?? '?', asset);
  return null;
}
/** A pool takes an amount of each token, so FloFi's own request asks for them. */
export const yieldPoolText = (market: YieldMarket, language: YieldLanguage): string => translate(language, '{0} takes an amount of each token. Choose it below to go on.', namesOf([market]).get(market.id)!);

// ── Several answers in one turn ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a yield tool shows the person, and what the conversation keeps of it. */
export type YieldCard = { readonly text: string; readonly context: YieldContext; readonly numbered?: true };
/**
 * The cards of one turn as one answer, in the order they were asked for, their markets numbered as one list so that "the 2nd" means one of them. Null when they are too many or too long
 * together: the caller then refuses the last one, and says so to whoever asked for it. `room`: the characters they may take.
 */
export function joinedCards(cards: readonly YieldCard[], room: number): YieldCard | null {
  const [first] = cards, last = cards.at(-1);
  if (!first || !last) return null;
  if (cards.length === 1) return first;
  const lists = cards.filter(card => card.numbered), listed: string[] = [], texts = cards.map(card => {
    if (!card.numbered) return card.text;
    const from = listed.length; listed.push(...card.context.ids);
    return from ? card.text.replace(/^(\d{1,2})(?=\. )/gm, number => String(Number(number) + from)) : card.text;
  });
  const ids = lists.length ? listed : [...new Set(cards.flatMap(card => card.context.ids))], alone = [...new Set(cards.filter(card => !card.numbered).map(card => card.context.focus ?? null))], [focus] = alone;
  const text = texts.join('\n\n');
  if (cards.length > YIELD_CARD_LIMITS.cards || ids.length > YIELD_CARD_LIMITS.markets || text.length > room) return null;
  return { text, context: { ids, ...alone.length === 1 && focus && ids.includes(focus) ? { focus } : {}, ask: last.context.ask, scope: last.context.scope, ...last.context.days ? { days: last.context.days } : {} }, ...lists.length ? { numbered: true as const } : {} };
}
