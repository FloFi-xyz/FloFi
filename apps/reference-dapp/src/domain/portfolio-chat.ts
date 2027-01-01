// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04, A06, A07): the person's portfolio as the chat says it, from the one snapshot the Portfolio page and MCP read too
 * (`domain/portfolio-snapshot.ts`). One set of figures, two ways to write them: FloFi's own cards on the web (`copilot-visuals.ts`), plain lines in Telegram.
 *
 * - Nothing is priced, converted or estimated here. A part of the portfolio ("in stablecoins", "on Base") is the snapshot's own rows, added up again by the snapshot's own
 *   aggregator, so a filtered total follows every rule of the whole one: what counts, what is partial and when the net is withheld.
 * - A figure says beside itself whether it is whole. What could not be read, what has no price and what is left out is said in words, each time.
 * - Names that come from a token's contract are data: bounded, inert, escaped, and told apart from the ones FloFi's own list vouches for. A token outside that list is never added to one
 *   of the same name, and never denied either: "you have no PEPE" is said only of a token no counted balance goes by.
 * - What an AI model may know of an answer is `PORTFOLIO_RECALL` and nothing else. `privateReport` recognises the reports kept by earlier builds, which stored no such note.
 *
 * Pure: no network, wallet, clock or model. English keys; Portuguese in `i18n/pt-portfolio-chat.ts`.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { translate } from '../i18n/translate.ts';
import { visualFence, visualLabel, visualPlaceholders, type VisualFigure } from './copilot-visuals.ts';
import { withAvalanche } from './coin-words.ts';
import { markdownText, shownInert, type MarketTokenRef } from './market-intelligence-chat.ts';
import { networkIdentity } from './network-registry.ts';
import { centsText, signedCents } from './portfolio-intelligence.ts';
import { PORTFOLIO_EVM_NETWORKS, STABLECOINS, type PortfolioAskKind, type PortfolioNetwork, type PortfolioScopeAsk } from './portfolio-intent.ts';
import { buildPortfolioSnapshot, countedAs, markedRow, type PortfolioSnapshot, type SnapshotProtocolCoverage, type SnapshotProtocolRead, type SnapshotRow, type WebPortfolioResult } from './portfolio-snapshot.ts';
import { collectablePart, moneyText, networkName, rewardsUnreadText, riskText, rowsPart, rowsTotal, SNAPSHOT_TEXT, snapshotGaps, snapshotGroups, networksOff, snapshotParts, UNPRICED_TEXT, walletFigures, type Said } from './portfolio-snapshot-text.ts';
import { assetBalances, assetIdentity, balanceOverview, balanceSources, spendCheck, type BalanceOverview, type BalanceSource, type HeldPart } from './spendable-balance.ts';
import { ratePercent } from './yield-text.ts';
import { holdingsTotal } from './bitcoin-holdings.ts';
import { formatAllocationShare, formatTokenAmount, shortAddress } from './wallet-portfolio.ts';

type Language = 'EN' | 'PT';
/** One read of the person's portfolio, as a surface hands it over: the snapshot, and what the surface knows is not in it. */
export type PortfolioReport = Omit<Extract<WebPortfolioResult, { ok: true }>, 'ok'>;
/** Where the answer is read: the web chat draws cards and has the app beside it; Telegram has neither. */
export type PortfolioPlace = 'WEB' | 'TELEGRAM';

// ── What a model may read of it ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The whole of what the conversation's transcript keeps of an answer about the person's funds: that it was given. Never a figure, a token, a network or a wallet. */
export const PORTFOLIO_RECALL = Object.freeze({ SHOWN: 'Flofi showed the user their own portfolio report. Its contents are private and are not repeated here.',
  WALLET: 'Flofi asked the user to connect a wallet or sign in to see their portfolio.', UNREAD: 'Flofi said the user\'s balances could not be read right now.',
  UNSUPPORTED: 'Flofi said which networks, protocols or periods its portfolio report covers.' } as const);
/** The longest note a stored message carries for the model (`ChatMessage.recall`). */
export const PORTFOLIO_RECALL_MAX = 600;
/**
 * Sentences the reports about a person's own funds were always written with, before a message carried its own note: the portfolio analyses and the lending positions. Read through
 * the catalog in both languages, so they are the words that were shown. One is enough, whatever else of the report is there.
 */
const PRIVATE_SENTENCES = ['Read only: nothing was proposed, signed or sent.', 'Balances read on chain: {0}.', 'Balances: read on chain from Solana at {0}.', 'Wallet balances only: DeFi positions (lending deposits, liquidity) are not included.',
  '{0} · {1} · ≈ {2} across {3} valued holdings.', 'Holdings without a value here: {0} (each line says why), so the total is partial.', '{0} of the valued total', 'Share of the valued total', 'Valued holdings',
  'These are price moves of the tokens (CoinGecko), not your profit or loss.', 'Estimated value change from price moves on your current balances: {0} (covers {1} of {2} valued holdings, ≈ {3} of value).',
  'An estimate from price moves only, as if your current balances had been held the whole period: not profit, and not your actual return (deposits, withdrawals, transfers and trades are not counted).',
  'PnL: CoinGecko\'s all-time figures from the trades it tracked; FloFi does not recompute them.', 'CoinGecko\'s wallet PnL: {0}. FloFi does not estimate it.', 'Your lending positions on Solana (connected wallet):',
  'Refer to a holding by its number ("research the 2nd"), or ask about another period ("and over 30 days?").'] as const;
const PRIVATE_MARKS: readonly string[] = [...new Set((['EN', 'PT'] as const).flatMap(language => PRIVATE_SENTENCES.map(key =>
  translate(language, key).split(/\{\d\}/).toSorted((a, b) => b.length - a.length)[0]!.trim())))];
/**
 * How a report of this build opens. It carries no fixed sentence to be known by (the owner's decision of 2026-12-23: a report shows figures, not notes about itself), so its first line
 * is: every form the renderers below give a title. A form that starts with what the person has or owes counts only with an amount there, so "You have two options" is not one.
 */
const REPORT_OPENINGS = ['You have {0}{1}', 'You have at least {0}{1}', 'You owe {0}{1}', 'You owe at least {0}{1}', 'You have no {0}{1}', 'No {0} was found in what could be read{1}', 'No {0} is in your wallets{1}', 'No {0} is counted in your portfolio{1}',
  'No total can be shown{0}', 'Nothing was found{0}', 'Nothing was found in what could be read{0}', 'You have no debt in the protocols FloFi reads{0}', 'No debt was found in what could be read{0}', 'Your debt has no value to show{0}',
  'You have no positions in the protocols FloFi reads{0}', 'No position was found in what could be read{0}', 'Your DeFi positions{0}', 'None of your positions has a rate FloFi can read now{0}', 'No rate was found in what could be read{0}',
  'Highest rate among your positions now: {0} on {1}{2}', 'Highest rate among the positions that could be read: {0} on {1}{2}', 'What is in your wallets has no value to show{0}', 'Available in your wallets: {0}{1}', 'Available, of what was checked: {0}{1}', 'What you can use could not be confirmed{0}', 'You can use {0}: {1} free on {2}', 'You do not have {0} available{1}', 'FloFi could not confirm that you have {0} available{1}',
  'You have {0} available, but not in one place{1}', 'Outside FloFi: {0}{1}', 'Your tokens{0}',
  'No tokens were found in your wallets{0}', 'No tokens were found in what could be read{0}', 'Without a price{0}', 'Every balance that was read has a price{0}', 'Fees and rewards to collect{0}', 'No fees or rewards to collect were found{0}',
  'No fees or rewards were found in what could be read{0}', '{0} in each wallet{1}', 'One wallet was read{0}', '{0} wallets were read{1}', 'FloFi knows no other wallet of yours: every wallet connected here or in your account was already counted.'] as const;
/** "$7,162.00", "US$ 7.162,00", "at least 100 USDC": money, or a quantity with a token's symbol. */
const AMOUNT = String.raw`\S{0,8} ?\S{0,8} ?(?:(?:US)?\$ ?[\d.,]+|[\d.,]+ \S*[A-Z]\S*)`;
const OPENING = new RegExp(`^(?:${[...new Set((['EN', 'PT'] as const).flatMap(language => REPORT_OPENINGS.map(key => translate(language, key).split(/(\{\d\})/).map(part =>
  part === '{0}' && /^You (have|owe)( at least)? \{0\}/.test(key) ? AMOUNT : part === '{0}' && key.startsWith('You have no {0}') ? String.raw`\S*[A-Z]\S*` : /^\{\d\}$/.test(part) ? '.*' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(''))))].join('|')})$`);
const plainOf = (text: string) => text.replace(/\\([\\`*_[\]~|()#>!+.-])/g, '$1');
/** Whether a stored FloFi message is a report of the person's own funds. Errs towards yes: a message taken for one is only not repeated to a model. */
export const privateReport = (text: string): boolean => { const plain = plainOf(text); return PRIVATE_MARKS.some(mark => plain.includes(mark))
  // Its title, after at most what was asked for and no report does (`UNSERVED`) and a greeting.
  || plain.split('\n').filter(line => line.trim()).slice(0, 4).some(line => line.length <= 400 && OPENING.test(line.replace(/^#+ /, '').trim())); };

/**
 * What a model may read of a message FloFi showed earlier, when a conversation is read back: the note kept with it (what the live transcript held), or, for a report stored before
 * messages carried one, that a report was shown. Any other text is the model's own or FloFi's public answer, with its visual blocks named and not repeated.
 */
export const recalledText = (message: { readonly text: string; readonly recall?: string | undefined }): string => message.recall ?? (privateReport(message.text) ? PORTFOLIO_RECALL.SHOWN : visualPlaceholders(message.text));

// ── The part asked about ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const LENDING: ReadonlySet<string> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
const STABLE_SYMBOLS: ReadonlySet<string> = new Set(['USDC', 'USDT', 'DAI', 'USDG', 'PYUSD', 'USDS', 'USDE', 'EURC', 'GHO', 'FDUSD', 'TUSD', 'LUSD', 'FRAX', 'CRVUSD', 'USDBC', 'USDC.E', 'USD₮0', 'USDT0', 'USD1', 'USDP', 'DEVUSDC']);
const BITCOIN_SYMBOLS: ReadonlySet<string> = new Set(['BTC', 'WBTC', 'CBBTC', 'TBTC', 'LBTC', 'BTCB', 'ZBTC', 'SOLVBTC']);
const symbolOf = (row: SnapshotRow) => row.asset.symbol.toUpperCase();
/** An identity FloFi vouches for: its list, its price registry, or a lending market that lists the asset. Anyone can deploy another token with the same letters. */
const vouched = (row: SnapshotRow) => row.catalog || row.asset.group !== row.asset.key || row.discovery === 'POSITION' && row.protocol !== null && LENDING.has(row.protocol);
/** Whether a row goes by the name asked for, whoever vouches for it. */
function called(row: SnapshotRow, filter: string): boolean {
  if (filter === STABLECOINS) return row.asset.group === 'USDC' || row.asset.group === 'USDT' || STABLE_SYMBOLS.has(symbolOf(row));
  if (filter === 'BTC') return row.asset.group === 'BTC' || BITCOIN_SYMBOLS.has(symbolOf(row));
  return row.asset.group === filter || symbolOf(row) === filter;
}
const POSITION_ASKS: ReadonlySet<PortfolioAskKind> = new Set(['POSITIONS', 'DEBT', 'FEES', 'BEST_RATE']), WHOLE_ASKS: ReadonlySet<PortfolioAskKind> = new Set(['TOTAL', 'OVERVIEW', 'HOLDINGS', 'NETWORKS']);
/** The snapshot's own reading of a protocol, from what its coverage states. Where the coverage no longer says how much was missed, the larger gap is taken. */
const readOf = (item: SnapshotProtocolCoverage): SnapshotProtocolRead => ({ ...item, lending: LENDING.has(item.protocol), gap: item.status === 'COMPLETE' ? 'NONE'
  : item.status === 'PARTIAL' ? item.debtUnknown || !LENDING.has(item.protocol) ? 'MISSING' : 'LIMITED' : item.status === 'UNSUPPORTED' ? item.notServed ? 'MISSING' : 'NONE' : 'MISSING' });
export type PortfolioPart = { /** The rows and coverage the question is about, with their own totals. */ readonly snapshot: PortfolioSnapshot;
  /** The same networks and wallets without the asset filter: what a share is a share of. */ readonly whole: PortfolioSnapshot;
  /** The asset asked for is held only as tokens nobody vouches for: `snapshot` is about those, and the answer says so beside the figure. */ readonly doubted: boolean;
  /** Counted tokens of the same name that nobody vouches for, beside ones FloFi does: shown apart with their address, never added. */ readonly others: readonly SnapshotRow[];
  /** Balances of that name that no total counts: suspected spam, too little market, a position's own token. */ readonly uncounted: readonly SnapshotRow[] };
const held = (row: SnapshotRow) => row.units === null || !/^0+$/.test(row.units);
const positionOf = (row: Pick<SnapshotRow, 'wallet' | 'positionId'>) => `${row.wallet}|${row.positionId}`;
/** A wallet's idle balance is in no protocol, so "available in Aave" asks for the position there. Both filters at once would find nothing and call it zero. */
const settled = (scope: PortfolioScopeAsk): PortfolioScopeAsk => scope.ask === 'AVAILABLE' && scope.protocols?.length ? { ...scope, ask: 'POSITIONS' }
  // A total or a list "of USDC", as a model may ask for one, is that asset's balance: the answer that says where it is, and whether FloFi vouches for it.
  : scope.assets?.length && WHOLE_ASKS.has(scope.ask) ? { ...scope, ask: 'BALANCE' } : scope;
/** The part of `snapshot` a question is about. An empty filter is the snapshot itself. */
export function portfolioPart(snapshot: PortfolioSnapshot, asked: PortfolioScopeAsk): PortfolioPart {
  const scope = settled(asked), defi = POSITION_ASKS.has(scope.ask) || Boolean(scope.protocols?.length), idle = scope.ask === 'AVAILABLE';
  const wallets = snapshot.wallets.flatMap((wallet, index) => scope.wallet === undefined || (typeof scope.wallet === 'number' ? index + 1 === scope.wallet : wallet.origin === (scope.wallet === 'OTHERS' ? 'ACCOUNT' : 'CONNECTED')) ? [index] : []);
  const place = (item: { readonly wallet: number; readonly network: string }) => wallets.includes(item.wallet) && (!scope.networks || (scope.networks as readonly string[]).includes(item.network));
  const protocol = (name: string | null) => !scope.protocols || name !== null && (scope.protocols as readonly string[]).includes(name);
  const only = (rows: readonly SnapshotRow[]): PortfolioSnapshot => buildPortfolioSnapshot({ observedAt: snapshot.observedAt, wallets: snapshot.wallets, rows, mocked: snapshot.mocked,
    // A question about positions is not made partial by a balance that could not be read, nor one about idle balances by a position.
    networks: snapshot.coverage.networks.filter(place).map(item => defi ? { ...item, status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, code: null } : item),
    protocols: idle ? [] : snapshot.coverage.protocols.filter(item => place(item) && protocol(item.protocol)).map(readOf), risk: snapshot.risk.filter(item => place(item) && protocol(item.protocol)),
    rewards: idle ? [] : (snapshot.rewards ?? []).filter(item => place(item) && protocol(item.protocol)) });
  const rows = snapshot.rows.filter(row => place(row) && protocol(row.protocol) && !(defi && row.protocol === null) && !(idle && row.protocol !== null)), named = scope.assets?.length ? rows.filter(row => scope.assets!.some(filter => called(row, filter))) : rows;
  const part = { whole: only(rows), doubted: false, others: [] as readonly SnapshotRow[], uncounted: [] as readonly SnapshotRow[] };
  if (!scope.assets?.length) return { ...part, snapshot: scope.networks || scope.protocols || scope.wallet !== undefined || defi || idle ? only(rows) : snapshot };
  // A loan is one thing: its debt, what backs it and its risk. Whichever side the asset is on, the whole position is the answer.
  if (scope.ask === 'DEBT') { const keys = new Set(named.filter(row => row.kind === 'DEBT' || row.kind === 'SUPPLIED').map(positionOf)); return { ...part, snapshot: only(rows.filter(row => row.positionId !== null && keys.has(positionOf(row)))) }; }
  if (scope.ask === 'UNPRICED') return { ...part, snapshot: only(named) };
  const counts = (row: SnapshotRow) => held(row) && !markedRow(row) && row.kind !== 'RECEIPT', chosen = new Set<SnapshotRow>(), others = new Set<SnapshotRow>();
  let sure = false;
  for (const filter of scope.assets) {
    const own = named.filter(row => called(row, filter)), known = own.filter(vouched), unknown = own.filter(row => !vouched(row) && counts(row)), listed = known.some(counts);
    for (const row of listed ? known : [...known, ...unknown]) chosen.add(row);
    if (listed) { sure = true; for (const row of unknown) others.add(row); }
  }
  return { ...part, snapshot: only(rows.filter(row => chosen.has(row))), doubted: !sure && [...chosen].some(counts), others: [...others], uncounted: named.filter(row => held(row) && (markedRow(row) || row.kind === 'RECEIPT' || row.locked === true)) };
}

// ── Writing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One piece of the answer in both forms. */
export type Piece = { readonly rich: string; readonly plain: string };
type Writer = { readonly language: Language; readonly place: PortfolioPlace; readonly t: (text: string, ...values: readonly string[]) => string };
const escaped = (text: string) => markdownText(text);
export const title = (text: string): Piece => ({ rich: `### ${escaped(text)}`, plain: text });
export const paragraph = (text: string): Piece => ({ rich: escaped(text), plain: text });
export const lines = (items: readonly string[]): Piece[] => items.length ? [{ rich: items.map(item => `- ${escaped(item)}`).join('\n'), plain: items.map(item => `· ${item}`).join('\n') }] : [];
/** `spoken`: a row as a line of its own, where the cells alone would not say what each one is. */
export const table = (header: readonly string[], align: readonly ('l' | 'r')[], rows: readonly (readonly string[])[], spoken?: readonly string[]): Piece[] => rows.length ? [{
  rich: [`| ${header.map(escaped).join(' | ')} |`, `|${align.map(side => side === 'r' ? '--:' : ':--').join('|')}|`, ...rows.map(row => `| ${row.map(escaped).join(' | ')} |`)].join('\n'),
  plain: (spoken ?? rows.map(row => row.filter(cell => cell !== '' && cell !== '—').join(' · '))).join('\n') }] : [];
/** USD to the cent, from the snapshot's exact text. */
const usd = (w: Writer, value: string | null) => value === null ? '—' : moneyText(value, w.language);
/** A figure that something is missing from says so where it stands, not in a line below it. */
const atLeast = (w: Writer, whole: boolean, figure: string) => whole ? figure : w.t('at least {0}', figure);
type Money = { readonly label: string; readonly usd: string | null };
/** The card a total is shown in: every figure to the cent, and beside the title whether it is whole. */
function moneyCard(w: Writer, heading: string, whole: boolean, items: readonly Money[]): Piece {
  const state = w.t(whole ? 'Complete' : 'Partial');
  const card = visualFence({ type: 'card', language: w.language, title: visualLabel(heading, 80) ?? 'FloFi', badge: { tone: whole ? 'complete' : 'partial', text: state },
    items: items.map((item): VisualFigure => ({ label: item.label, value: item.usd === null ? null : Number(item.usd), format: 'usd', exact: true })) });
  const plain = items.map(item => `${item.label}: ${usd(w, item.usd)}`).join('\n');
  return { rich: card ?? plain.split('\n').map(escaped).join('  \n'), plain };
}
type Bar = { readonly label: string; readonly perMille: number; readonly network?: string; readonly symbol?: string; readonly mint?: string };
const BARS = 8;
/** Shares as bars, largest first, the rest added up in one bar with its count. */
function shareBars(w: Writer, heading: string, bars: readonly Bar[]): Piece[] {
  if (bars.length < 2) return [];
  const cut = bars.length > BARS + 1 ? bars.slice(BARS) : [], shown: readonly Bar[] = [...cut.length ? bars.slice(0, BARS) : bars,
    ...cut.length ? [{ label: w.t('{0} others', String(cut.length)), perMille: cut.reduce((sum, bar) => sum + bar.perMille, 0) }] : []];
  const visual = visualFence({ type: 'bar', language: w.language, title: visualLabel(heading, 80) ?? 'FloFi', format: 'percent', whole: true, items: shown.map(bar => ({ label: visualLabel(bar.label, 60) ?? '?', value: bar.perMille / 10,
    ...bar.network ? { network: bar.network } : bar.symbol && visualLabel(bar.symbol, 20) ? { asset: { symbol: visualLabel(bar.symbol, 20)!, ...bar.mint ? { mint: bar.mint } : {} } } : {} })) });
  const plain = `${heading}\n${shown.map(bar => `${bar.label} ${formatAllocationShare(bar.perMille, w.language)}`).join('\n')}`;
  return [{ rich: visual ?? lines(plain.split('\n'))[0]!.rich, plain }];
}

// ── Rows in words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const byValue = (a: SnapshotRow, b: SnapshotRow) => { const difference = (signedCents(b.valueUsd) ?? -1n) - (signedCents(a.valueUsd) ?? -1n); return difference > 0n ? 1 : difference < 0n ? -1 : 0; };
const nameOf = (w: Writer, row: Pick<SnapshotRow, 'asset'>) => shownInert(row.asset.symbol, 20) ?? w.t('unnamed token');
const amountOf = (w: Writer, row: SnapshotRow) => { const units = row.displayUnits === undefined ? row.units : row.displayUnits;
  return units === null ? w.t('balance not shown') : `${formatTokenAmount(units, row.asset.decimals, w.language)} ${nameOf(w, row)}`; };
const valueOf = (w: Writer, row: SnapshotRow) => row.valueUsd === null ? w.t('no value') : usd(w, row.valueUsd);
const several = (snapshot: PortfolioSnapshot) => new Set(snapshot.rows.map(row => row.wallet)).size > 1;
const walletOf = (snapshot: PortfolioSnapshot, index: number) => shortAddress(snapshot.wallets[index]!.address);
const KIND: Readonly<Record<string, string>> = { LIQUID: 'In the wallet', RECEIPT: 'Position token', SUPPLIED: 'Deposit', LIQUIDITY: 'Liquidity', DEBT: 'Debt', COLLECTABLE_FEE: 'Fees to collect', REWARD: 'Rewards to collect' };
const RANGE: Readonly<Record<string, string>> = { IN_RANGE: 'In range', BELOW_RANGE: 'Out of range (below)', ABOVE_RANGE: 'Out of range (above)' };
/** "Base · Aave V3 · Deposit", with the wallet when the answer is about more than one. */
const whereOf = (w: Writer, snapshot: PortfolioSnapshot, row: SnapshotRow, kind = true) => [networkName(row.network), ...row.protocol ? [row.protocol] : [], ...kind ? [w.t(KIND[row.kind] ?? row.kind)] : [],
  ...several(snapshot) ? [walletOf(snapshot, row.wallet)] : []].join(' · ');
/** What a deposit earns in all, its protocol's own rewards included where they are paid into it: the rate the yield answers show for the same position (`yield-chat-text.ts`), written the same way. */
const rateValue = (row: SnapshotRow): string | null => row.apyRewardedPercent ?? row.apyPercent;
const rateOf = (w: Writer, row: SnapshotRow) => row.kind === 'LIQUIDITY' ? row.locked ? w.t('Locked for good') : row.rangeState ? w.t(RANGE[row.rangeState]!) : '—' : rateValue(row) === null ? w.t('rate not read') : w.t('{0} APY', ratePercent(rateValue(row), w.language)!);
/** The first `max` rows, and how many more there are with what they add up to. */
function cut(w: Writer, rows: readonly SnapshotRow[], max: number): { readonly shown: readonly SnapshotRow[]; readonly rest: readonly string[] } {
  if (rows.length <= max) return { shown: rows, rest: [] };
  const rest = rows.slice(max), { usd: total, complete } = rowsPart(rest);
  return { shown: rows.slice(0, max), rest: [total === null ? w.t('…and {0} more, without a value.', String(rest.length)) : w.t('…and {0} more, worth {1} together.', String(rest.length), atLeast(w, complete, usd(w, total)))] };
}
const lockedLine = (w: Writer, rows: readonly SnapshotRow[]): readonly string[] => rows.some(row => row.locked) ? [w.t('Liquidity that is locked for good is in no total.')] : [];
/** The same for positions, cut between two of them: a deposit is never shown without the debt it backs, and what is owed is never added to what is held. */
function cutPositions(w: Writer, rows: readonly SnapshotRow[], max: number): { readonly shown: readonly SnapshotRow[]; readonly rest: readonly string[] } {
  const keys = [...new Set(rows.map(positionOf))], shown: SnapshotRow[] = [];
  let taken = 0;
  for (const key of keys) {
    const own = rows.filter(row => positionOf(row) === key);
    if (taken && shown.length + own.length > max) break;
    shown.push(...own); taken++;
  }
  const locked = lockedLine(w, rows), rest = rows.filter(row => !shown.includes(row)), assets = rowsPart(rest.filter(row => row.kind !== 'DEBT' && !row.locked)), debts = rowsPart(rest.filter(row => row.kind === 'DEBT')), left = keys.length - taken, count = String(left);
  if (!rest.length) return { shown, rest: locked };
  const worth = assets.usd === null ? null : atLeast(w, assets.complete, usd(w, assets.usd)), owed = debts.usd === null ? null : atLeast(w, debts.complete, usd(w, debts.usd));
  if (left === 1) return { shown, rest: [worth === null ? w.t('…and 1 more position, without a value.') : owed === null ? w.t('…and 1 more position, worth {0}.', worth) : w.t('…and 1 more position, worth {0}, with {1} owed on it.', worth, owed), ...locked] };
  return { shown, rest: [worth === null ? w.t('…and {0} more positions, without a value.', count) : owed === null ? w.t('…and {0} more positions, worth {1} together.', count, worth) : w.t('…and {0} more positions, worth {1} together, with {2} owed on them.', count, worth, owed), ...locked] };
}
const phrase = (w: Writer, said: Said) => w.t(said.text, ...said.values.map(value => shownInert(value, 400) ?? ''));

// ── The answer ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Filters are kept in capitals; these symbols are written otherwise. */
const WRITTEN: Readonly<Record<string, string>> = Object.fromEntries(['cbBTC', 'tBTC', 'wstETH', 'stETH', 'rETH', 'cbETH', 'weETH', 'ezETH', 'JitoSOL', 'mSOL', 'USDe', 'sUSDe', 'USDS'].map(symbol => [symbol.toUpperCase(), symbol]));
const assetName = (w: Writer, filter: string) => filter === STABLECOINS ? w.t('Stablecoins') : filter === 'BTC' ? 'Bitcoin' : Object.hasOwn(WRITTEN, filter) ? WRITTEN[filter]! : filter;
/** " · USDC · Base": which part the answer is about, always in its first line. */
function scopeText(w: Writer, snapshot: PortfolioSnapshot, scope: PortfolioScopeAsk, assets = true): string {
  const evm = scope.networks?.length === PORTFOLIO_EVM_NETWORKS.length && PORTFOLIO_EVM_NETWORKS.every(key => scope.networks!.includes(key));
  const wallet = scope.wallet === 'CONNECTED' ? w.t('wallets connected here') : scope.wallet === 'OTHERS' ? w.t('other wallets of your account') : typeof scope.wallet === 'number' && snapshot.wallets[scope.wallet - 1] ? walletOf(snapshot, scope.wallet - 1) : null;
  return [...assets ? (scope.assets ?? []).map(item => assetName(w, item)) : [], ...evm ? ['EVM'] : (scope.networks ?? []).map(networkName), ...scope.protocols ?? [], ...wallet ? [wallet] : []].map(item => ` · ${item}`).join('');
}
const LISTED = 15;
/** The balances a numbered list refers to, in its order. Bitcoin and unread identities are shown and not numbered: nothing later can act on them by number. */
const numbered = (rows: readonly SnapshotRow[]) => { let next = 0; return rows.map(row => ({ row, number: row.network === 'bitcoin' ? null : ++next })); };
const liquid = (snapshot: PortfolioSnapshot) => snapshot.rows.filter(row => (row.kind === 'LIQUID' || row.kind === 'RECEIPT') && !markedRow(row) && held(row)).toSorted(byValue);
/** What a reader must know about a token's name: that it stands for a position, or that FloFi does not vouch for it, with the address that tells it from another. */
const doubtOf = (w: Writer, row: SnapshotRow): string | null => row.kind === 'RECEIPT' ? w.t(KIND.RECEIPT!) : vouched(row) ? null : `${w.t('not verified')}${row.asset.address ? ` ${shortAddress(row.asset.address)}` : ''}`;
function tokenTable(w: Writer, snapshot: PortfolioSnapshot, rows: readonly SnapshotRow[], count: boolean): Piece[] {
  const many = several(snapshot), items = numbered(rows).map(({ row, number }) => ({ row, number: !count ? null : number === null ? '·' : `${number}.`, place: `${networkName(row.network)}${many ? ` · ${walletOf(snapshot, row.wallet)}` : ''}`,
    doubt: doubtOf(w, row) }));
  return table([...count ? ['#'] : [], w.t('Token'), w.t('Network'), w.t('Balance'), w.t('Value')], [...count ? ['r' as const] : [], 'l', 'l', 'r', 'r'],
    items.map(({ row, number, place, doubt }) => [...number === null ? [] : [number], `${nameOf(w, row)}${doubt ? ` (${doubt})` : ''}`, place, amountOf(w, row), valueOf(w, row)]),
    items.map(({ row, number, place, doubt }) => `${number === null ? '' : `${number} `}${amountOf(w, row)}${doubt ? ` (${doubt})` : ''} · ${place} · ${valueOf(w, row)}`));
}
const positions = (snapshot: PortfolioSnapshot) => snapshot.rows.filter(row => (row.kind === 'SUPPLIED' || row.kind === 'LIQUIDITY' || row.kind === 'DEBT') && held(row))
  // One position's rows stay together, the largest position first.
  .toSorted((a, b) => { const of = (row: SnapshotRow) => snapshot.rows.filter(other => other.positionId === row.positionId && other.wallet === row.wallet).reduce((sum, other) => sum + (signedCents(other.valueUsd) ?? 0n), 0n);
    const key = (row: SnapshotRow) => `${row.wallet}:${row.positionId}`, difference = of(b) - of(a);
    return key(a) === key(b) ? Number(a.kind === 'DEBT') - Number(b.kind === 'DEBT') || byValue(a, b) : difference > 0n ? 1 : difference < 0n ? -1 : key(a) < key(b) ? -1 : 1; });
const positionTable = (w: Writer, snapshot: PortfolioSnapshot, rows: readonly SnapshotRow[]) => table([w.t('Position'), w.t('Balance'), w.t('Value'), w.t('Rate or range now')], ['l', 'r', 'r', 'r'],
  rows.map(row => [whereOf(w, snapshot, row), amountOf(w, row), valueOf(w, row), rateOf(w, row)]));
/** Each loan's risk in its protocol's own terms. */
const risks = (w: Writer, snapshot: PortfolioSnapshot): string[] => snapshot.risk.flatMap(risk => {
  const said = snapshot.rows.some(row => row.kind === 'DEBT' && row.positionId === risk.positionId && row.wallet === risk.wallet && held(row)) ? riskText(risk, w.language) : null;
  return said ? [`${risk.protocol} · ${networkName(risk.network)}${several(snapshot) ? ` · ${walletOf(snapshot, risk.wallet)}` : ''}: ${said.map(item => phrase(w, item)).join(' ')}`] : []; });

type Context = { readonly w: Writer; readonly scope: PortfolioScopeAsk; readonly report: PortfolioReport; readonly part: PortfolioPart; readonly whole: boolean };
/** Whether every debt the question covers was looked for and has a price. */
const debtsWhole = ({ part, report }: Context) => snapshotParts(part.snapshot).debt.complete && !report.omittedWallets;
/** The first sentence: what there is, in one figure. "At least" when something was not read or has no price, because the total can only be higher. */
function haveText(context: Context): string {
  const { w, part, scope, whole } = context, { grossUsd, debtUsd, netUsd } = part.snapshot.totals, where = scopeText(w, part.snapshot, scope);
  if (grossUsd === null) return w.t('No total can be shown{0}', where);
  if (signedCents(grossUsd) === 0n && !(signedCents(debtUsd) ?? 0n)) return w.t(whole ? 'Nothing was found{0}' : 'Nothing was found in what could be read{0}', where);
  if (debtUsd !== null && signedCents(debtUsd)! > 0n) return netUsd === null ? w.t(whole ? 'You have {0} and owe {1}{2}' : 'You have at least {0} and owe {1}{2}', usd(w, grossUsd), atLeast(w, debtsWhole(context), usd(w, debtUsd)), where)
    : w.t(whole ? 'You have {0} and owe {1}: {2} net{3}' : 'You have at least {0} and owe {1}: {2} net{3}', usd(w, grossUsd), usd(w, debtUsd), usd(w, netUsd), where);
  return w.t(whole ? 'You have {0}{1}' : 'You have at least {0}{1}', usd(w, grossUsd), where);
}
function totalCard(context: Context): Piece {
  const { w, part: { snapshot }, scope, whole } = context, { grossUsd, walletUsd, defiUsd, debtUsd, netUsd } = snapshot.totals, defi = Boolean(scope.protocols?.length);
  return moneyCard(w, `${w.t('Your portfolio')}${scopeText(w, snapshot, scope)}`, whole, [{ label: w.t(whole ? 'Total value' : 'Total value (partial)'), usd: grossUsd }, ...defi ? [] : [{ label: w.t('In your wallets'), usd: walletUsd }],
    { label: w.t('In DeFi'), usd: defiUsd }, { label: w.t('Debt'), usd: debtUsd }, { label: w.t('Net worth'), usd: netUsd }]);
}
const networkBars = (w: Writer, snapshot: PortfolioSnapshot) => shareBars(w, w.t('Your assets by network'), snapshot.allocation.byNetwork.map(share => ({ label: share.label, perMille: share.perMille, network: share.key })));
const assetBars = (w: Writer, snapshot: PortfolioSnapshot) => shareBars(w, w.t('Your assets by token'), snapshot.allocation.byAsset.map(share => {
  const row = snapshot.rows.find(item => item.asset.group === share.key), symbol = shownInert(share.label, 20) ?? w.t('unnamed token');
  const same = snapshot.allocation.byAsset.filter(other => other.label === share.label).length > 1, mint = row?.network === 'solana' ? row.asset.address ?? SOLANA_MAINNET_TOKENS.SOL.mint : undefined;
  return { label: same && row ? `${symbol} · ${networkName(row.network)}` : symbol, perMille: share.perMille, symbol, ...mint ? { mint } : {} }; }));
/** The rows' one amount, when they are one asset ("100 USDC"): the same token on several networks, never two contracts that only share a name. Null otherwise. */
function amountIn(w: Writer, rows: readonly SnapshotRow[]): string | null {
  const one = rows.length > 0 && new Set(rows.map(row => `${assetIdentity(row)}|${row.asset.decimals}`)).size === 1 && rows.every(row => row.units !== null && row.displayUnits === undefined);
  return one ? `${formatTokenAmount(String(rows.reduce((sum, row) => sum + BigInt(row.units!), 0n)), rows[0]!.asset.decimals, w.language)} ${nameOf(w, rows[0]!)}` : null;
}
/** Each wallet's part of what was asked, so the lines add up to the figure they stand under. `snapshot`: the part, with its own rows and coverage. */
function walletTable({ w, scope }: Context, snapshot: PortfolioSnapshot, shown: readonly number[]): Piece[] {
  const unread = (index: number) => snapshot.coverage.protocols.some(item => item.wallet === index && item.debtUnknown), family = { eip155: 'EVM', solana: 'Solana', bip122: 'Bitcoin' } as const;
  const own = (index: number) => snapshot.rows.filter(row => row.wallet === index && row.kind !== 'DEBT' && countedAs(row) !== null && held(row));
  const items = walletFigures(snapshot).filter(item => shown.includes(item.index)).map(item => ({ number: `${item.index + 1}.`, balance: amountIn(w, own(item.index)) ?? '—', assets: usd(w, item.assetsUsd), debt: item.debtUsd !== null ? usd(w, item.debtUsd) : unread(item.index) || !item.debtComplete ? '—' : usd(w, '0.00'), state: w.t(item.complete ? 'Complete' : 'Partial'),
    name: `${walletOf(snapshot, item.index)} · ${family[item.wallet.namespace]}${w.place === 'WEB' ? ` · ${w.t(item.wallet.origin === 'CONNECTED' ? 'connected here' : 'in your account')}` : ''}` }));
  if (scope.assets?.length) return table(['#', w.t('Wallet'), w.t('Balance'), w.t('Value'), w.t('State')], ['r', 'l', 'r', 'r', 'l'], items.map(item => [item.number, item.name, item.balance, item.assets, item.state]),
    items.map(item => `${item.number} ${item.name}: ${item.balance === '—' ? '' : `${item.balance}, `}${item.assets} (${item.state})`));
  return table(['#', w.t('Wallet'), w.t('Assets'), w.t('Debt'), w.t('State')], ['r', 'l', 'r', 'r', 'l'], items.map(item => [item.number, item.name, item.assets, item.debt, item.state]),
    items.map(item => `${item.number} ${item.name}: ${item.assets}${item.debt === '—' ? '' : `, ${w.t('debt {0}', item.debt)}`} (${item.state})`));
}
function walletPieces(context: Context, wallets: readonly number[]): Piece[] {
  const { w, scope, part: { snapshot }, report } = context, where = scopeText(w, snapshot, scope), total = snapshot.totals.grossUsd, all = report.snapshot.wallets.map((_, index) => index);
  if (scope.wallet === 'OTHERS' && !wallets.length) { const { wallet: _others, ...every } = scope; void _others;
    return [title(w.t('FloFi knows no other wallet of yours: every wallet connected here or in your account was already counted.')), ...walletTable(context, portfolioPart(report.snapshot, every).snapshot, all)]; }
  const names = scope.assets?.length ? assetNames(w, scope) : null, place = scopeText(w, snapshot, scope, false);
  if (names && context.part.uncounted.length && !snapshot.rows.some(row => countedAs(row) !== null && held(row))) return uncountedPieces(context);
  return [title(names ? total === null ? w.t('{0} in each wallet{1}', names, place) : w.t('{0} in each wallet: {1}{2}', names, atLeast(w, context.whole, usd(w, total)), place)
    : wallets.length === 1 ? w.t('One wallet was read{0}', where) : w.t('{0} wallets were read{1}', String(wallets.length), where)), ...walletTable(context, snapshot, wallets), ...names ? [...context.part.doubted ? tokenTable(w, snapshot, liquid(snapshot), false) : [], ...apart(context)] : []];
}

const assetNames = (w: Writer, scope: PortfolioScopeAsk) => (scope.assets ?? []).map(item => assetName(w, item)).join(' + ');
/** The tokens of the same name that the figure above leaves out, each with its address and value: told, and never mixed in. */
function apart({ w, part, scope }: Context): Piece[] {
  if (!part.others.length) return [];
  const { shown, rest } = cut(w, part.others.toSorted(byValue), 6), { usd: total, complete } = rowsPart(part.others), count = String(part.others.length);
  return [paragraph(scope.assets?.length === 1 && scope.assets[0] === STABLECOINS && total !== null ? w.t('Stablecoins that FloFi does not verify: {0}, worth {1}. They are not counted here.', count, atLeast(w, complete, usd(w, total)))
    : w.t('Tokens that use the same name and that FloFi does not verify: {0}. They are not counted here.', count)), ...tokenTable(w, part.snapshot, shown, false), ...lines(rest)];
}
/** An asset held only as balances no total counts: named with the reason of each, never "you have none". */
function uncountedPieces({ w, part, scope }: Context): Piece[] {
  const { shown, rest } = cut(w, part.uncounted, 6);
  return [title(w.t('No {0} is counted in your portfolio{1}', assetNames(w, scope), scopeText(w, part.snapshot, scope, false))), ...table([w.t('Token'), w.t('Where'), w.t('Balance'), w.t('Why')], ['l', 'l', 'r', 'l'],
    shown.map(row => { const doubt = doubtOf(w, row); return [`${nameOf(w, row)}${doubt ? ` (${doubt})` : ''}`, whereOf(w, part.snapshot, row, false), amountOf(w, row), row.locked ? w.t('Locked for good') : w.t(UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])]; })), ...lines(rest)];
}
function balancePieces(context: Context): Piece[] {
  const { w, scope, part } = context, { snapshot, whole } = part, rows = snapshot.rows.filter(row => countedAs(row) !== null && row.kind !== 'DEBT' && held(row)).toSorted(byValue), { shown, rest } = cut(w, rows, 12), where = scopeText(w, snapshot, scope, false);
  const names = assetNames(w, scope), debts = snapshot.rows.filter(row => row.kind === 'DEBT' && held(row)), value = snapshot.totals.grossUsd, amount = amountIn(w, rows), said: string[] = [];
  if (debts.length) said.push(w.t(shown.length ? 'You also owe {0}.' : 'You owe {0}.', debts.map(row => `${amountOf(w, row)} (${valueOf(w, row)}) · ${whereOf(w, snapshot, row, false)}`).join('; ')));
  if (!shown.length) return [...part.uncounted.length ? uncountedPieces(context) : [title(context.whole ? w.t('You have no {0}{1}', names, where) : w.t('No {0} was found in what could be read{1}', names, where))], ...lines(said)];
  const some = atLeast(w, context.whole, amount ?? usd(w, value)), worthless = value === null || signedCents(value) === 0n;
  const out: Piece[] = [title(part.doubted ? amount && !worthless ? w.t('You have {0} that FloFi does not verify, worth {1}{2}', some, usd(w, value), where) : amount ? w.t('You have {0} that FloFi does not verify{1}', some, where) : w.t('You have {0} in {1} that FloFi does not verify{2}', some, names, where)
    : amount ? worthless ? w.t('You have {0}{1}', some, where) : w.t('You have {0}, worth {1}{2}', some, usd(w, value), where) : w.t('You have {0} in {1}{2}', some, names, where)),
  ...table([w.t('Where'), w.t('Balance'), w.t('Value')], ['l', 'r', 'r'], shown.map(row => { const doubt = doubtOf(w, row); return [whereOf(w, snapshot, row), `${amountOf(w, row)}${doubt ? ` (${doubt})` : ''}`, valueOf(w, row)]; })), ...lines(rest)];
  const cents = signedCents(value), all = signedCents(whole.totals.grossUsd);
  // A share that rounds to nothing would read as "none of it".
  if (cents && all && cents < all && cents * 1000n / all > 0n) said.unshift(w.t('That is {0} of your assets with a price{1}.', formatAllocationShare(Number(cents * 1000n / all), w.language), where));
  return [...out, ...lines([...said, ...lockedLine(w, part.uncounted)]), ...apart(context)];
}
/** The first line about a loan. An asset is on one side of it: what is owed in it, what is deposited of it, or neither, and then the loans there are are still said. */
function debtTitle(context: Context, rows: readonly SnapshotRow[]): string {
  const { w, part, scope } = context, { snapshot } = part, where = scopeText(w, snapshot, scope, false), sure = debtsWhole(context) && rows.every(row => row.valueUsd !== null), all = rowsTotal(rows);
  const names = assetNames(w, scope), of = (kind: string) => scope.assets?.length ? snapshot.rows.filter(row => row.kind === kind && held(row) && scope.assets!.some(filter => called(row, filter))) : [], owed = of('DEBT'), backing = of('SUPPLIED');
  if (owed.length) { const { usd: total, complete } = rowsPart(owed); return total === null ? w.t('Your debt has no value to show{0}', scopeText(w, snapshot, scope)) : w.t(sure && complete ? 'You owe {0}{1}' : 'You owe at least {0}{1}', usd(w, total), scopeText(w, snapshot, scope)); }
  if (all === null) return w.t('Your debt has no value to show{0}', where);
  if (backing.length) { const { usd: total, complete } = rowsPart(backing), amount = amountIn(w, backing), worth = total === null ? w.t('no value') : atLeast(w, complete, usd(w, total));
    return w.t('You have {0} deposited in positions that owe {1}{2}', amount ? `${amount} (${worth})` : `${worth} · ${names}`, atLeast(w, sure, usd(w, all)), where); }
  if (names) return w.t('You owe {0}, and no {1} is owed or deposited there{2}', atLeast(w, sure, usd(w, all)), names, where);
  const deposits = rowsPart(snapshot.rows.filter(row => row.kind === 'SUPPLIED' && held(row) && rows.some(debt => positionOf(debt) === positionOf(row))));
  return deposits.usd === null ? w.t(sure ? 'You owe {0}{1}' : 'You owe at least {0}{1}', usd(w, all), where) : w.t('You owe {0}, with {1} deposited in the same positions{2}', atLeast(w, sure, usd(w, all)), atLeast(w, deposits.complete, usd(w, deposits.usd)), where);
}
function debtPieces(context: Context): Piece[] {
  const { w, part, scope } = context, owes = (from: PortfolioSnapshot) => from.rows.filter(row => row.kind === 'DEBT' && held(row));
  // No loan has the asset on either side: the loans the person does have are the answer, never "no debt".
  const snapshot = owes(part.snapshot).length ? part.snapshot : part.whole, rows = owes(snapshot), where = scopeText(w, snapshot, scope, false);
  if (!rows.length) {
    const deposits = snapshot.rows.filter(row => row.kind === 'SUPPLIED' && held(row)).toSorted(byValue), { shown, rest } = cut(w, deposits, 8);
    return [title(w.t(debtsWhole(context) ? 'You have no debt in the protocols FloFi reads{0}' : 'No debt was found in what could be read{0}', where)),
      ...deposits.length ? [paragraph(w.t('Your deposits there, which back no loan that was read:')), ...positionTable(w, snapshot, shown), ...lines(rest)] : []];
  }
  const keys = [...new Set(rows.map(positionOf))], shown = keys.slice(0, 4);
  const pieces = shown.map(key => {
    const debts = rows.filter(row => positionOf(row) === key), first = debts[0]!, backing = snapshot.rows.filter(row => row.kind === 'SUPPLIED' && positionOf(row) === key && held(row));
    const risk = snapshot.risk.find(item => item.positionId === first.positionId && item.wallet === first.wallet), said = risk ? riskText(risk, w.language) : null, heading = `${first.protocol ?? ''} · ${networkName(first.network)}${several(snapshot) ? ` · ${walletOf(snapshot, first.wallet)}` : ''}`;
    const partial = [...debts, ...backing].some(row => row.valueUsd === null), note = [`${w.t('Debt')}: ${debts.map(row => `${amountOf(w, row)}, ${rateOf(w, row)}`).join('; ')}.`,
      ...backing.length ? [`${w.t('Collateral')}: ${backing.map(row => amountOf(w, row)).join(', ')}.`] : [], ...said ? said.map(item => phrase(w, item)) : [w.t('Its risk could not be read.')]].join(' ');
    const figures: VisualFigure[] = [{ label: w.t('Debt'), value: Number(rowsTotal(debts) ?? Number.NaN), format: 'usd', exact: true }, { label: w.t('Collateral'), value: Number(rowsTotal(backing) ?? Number.NaN), format: 'usd', exact: true },
      // Cut, never rounded up: a health factor is not shown safer than it is.
      ...risk?.healthFactor ? [{ label: w.t('Health factor'), value: Math.floor(Number(risk.healthFactor) * 100) / 100, format: 'number' as const }] : [],
      ...risk && risk.ltvBps !== null ? [{ label: w.t('Loan to value'), value: risk.ltvBps / 100, format: 'percent' as const }] : [], ...risk && risk.liquidationLtvBps !== null ? [{ label: w.t('Liquidation from'), value: risk.liquidationLtvBps / 100, format: 'percent' as const }] : []];
    const card = visualFence({ type: 'card', language: w.language, title: visualLabel(heading, 80) ?? 'FloFi', ...partial ? { badge: { tone: 'partial', text: w.t('Partial') } } : {}, items: figures.map(item => item.value === null || Number.isNaN(item.value) ? { ...item, value: null } : item), note: note.slice(0, 400) });
    const plain = [heading, `${w.t('Debt')}: ${usd(w, rowsTotal(debts))}`, `${w.t('Collateral')}: ${usd(w, rowsTotal(backing))}`, note].join('\n');
    return { rich: card ?? plain.split('\n').map(escaped).join('  \n'), plain };
  });
  return [title(debtTitle(context, rows)), ...pieces, ...lines(keys.length > shown.length ? [w.t('…and {0} more loans.', String(keys.length - shown.length))] : [])];
}
function positionPieces(context: Context, max: number): Piece[] {
  const { w, part: { snapshot }, scope, whole } = context, rows = positions(snapshot), { shown, rest } = cutPositions(w, rows, max), where = scopeText(w, snapshot, scope), { defiUsd, debtUsd } = snapshot.totals;
  if (!rows.length) return [title(w.t(whole ? 'You have no positions in the protocols FloFi reads{0}' : 'No position was found in what could be read{0}', where))];
  // "How much USDC do I have on Aave?", where USDC is only owed: a loan, and never a position worth nothing.
  if (scope.assets?.length && rows.every(row => row.kind === 'DEBT')) { const loan: PortfolioScopeAsk = { ...scope, ask: 'DEBT' }; return debtPieces({ ...context, scope: loan, part: portfolioPart(context.report.snapshot, loan) }); }
  const owes = debtUsd !== null && signedCents(debtUsd)! > 0n, sure = debtsWhole(context), placed = defiUsd === null ? null : atLeast(w, whole, usd(w, defiUsd));
  return [title(placed === null ? w.t('Your DeFi positions{0}', where) : owes ? w.t('Your DeFi positions: {0}, and {1} of debt{2}', placed, atLeast(w, sure, usd(w, debtUsd)), where) : w.t('Your DeFi positions: {0}{1}', placed, where)),
    ...positionTable(w, snapshot, shown), ...lines([...rest, ...owes && scope.protocols?.length ? [w.t('A debt limits how much of its deposit can be withdrawn.')] : [], ...risks(w, snapshot)])];
}
function ratePieces({ w, part: { snapshot }, scope, whole }: Context): Piece[] {
  const supplied = snapshot.rows.filter(row => row.kind === 'SUPPLIED' && held(row)), rated = supplied.filter(row => rateValue(row) !== null).toSorted((a, b) => Number(rateValue(b)) - Number(rateValue(a))), pools = snapshot.rows.some(row => row.kind === 'LIQUIDITY' && held(row));
  const where = scopeText(w, snapshot, scope), said = [...supplied.length > rated.length ? [w.t('Deposits whose rate could not be read: {0}.', String(supplied.length - rated.length))] : [],
    ...pools ? [w.t('Your liquidity positions are not in this order: what they earn comes from trades in the pool, and FloFi states no rate for it.')] : [], ...rated.length ? [w.t('Rates change all the time. This is the order they are in now, not advice.')] : []];
  // A deposit that was not read, or whose rate was not, may well be the highest: "among your positions" is said only when all of them were.
  const all = whole && supplied.length === rated.length;
  if (!rated.length) return [title(w.t(all ? 'None of your positions has a rate FloFi can read now{0}' : 'No rate was found in what could be read{0}', where)), ...lines(said)];
  const { shown, rest } = cut(w, rated, 10);
  return [title(w.t(all ? 'Highest rate among your positions now: {0} on {1}{2}' : 'Highest rate among the positions that could be read: {0} on {1}{2}', rateOf(w, rated[0]!), `${nameOf(w, rated[0]!)} · ${rated[0]!.protocol ?? ''} · ${networkName(rated[0]!.network)}`, '')),
    ...table([w.t('Position'), w.t('Rate now'), w.t('Balance'), w.t('Value')], ['l', 'r', 'r', 'r'], shown.map(row => [whereOf(w, snapshot, row, false), rateOf(w, row), amountOf(w, row), valueOf(w, row)])), ...lines([...rest, ...said])];
}
/** What may be less than the figure says: nobody read what open work holds of it. Every other gap can only hide more. */
const MAY_BE_LESS: ReadonlySet<string> = new Set(['HOLDS_NOT_READ', 'WALLET_NOT_PROVEN']);
/** What of the person's balances can be used, from the sources of `spendable-balance.ts`: never a deposit, and never what is held back, which is said apart with its reason. */
function availablePieces(context: Context): Piece[] {
  const { w, part, scope, report, whole } = context, { snapshot } = part, where = scopeText(w, snapshot, scope), place = scopeText(w, snapshot, scope, false), asked = Boolean(scope.assets?.length);
  const covers = (item: { readonly wallet: number; readonly network: string }) => snapshot.coverage.networks.some(own => own.wallet === item.wallet && own.network === item.network);
  const sources = balanceSources(report.snapshot).filter(source => snapshot.rows.some(row => row.kind === 'LIQUID' && row.wallet === source.wallet && row.asset.key === source.asset.key)), overview = balanceOverview(report.snapshot, sources, covers);
  const deposited = portfolioPart(report.snapshot, { ...scope, ask: 'POSITIONS' }).snapshot.totals.defiUsd, elsewhere = deposited !== null && signedCents(deposited)! > 0n ? [w.t('Also in DeFi positions: {0}.', usd(w, deposited))] : [];
  if (asked && !sources.length) return [...part.uncounted.length ? uncountedPieces(context) : [title(w.t(whole ? 'No {0} is in your wallets{1}' : 'No {0} was found in what could be read{1}', assetNames(w, scope), place))], ...lines(elsewhere)];
  // All of it is theirs, and none of it is anything an operation here could take: said with its value, never as zero available.
  if (asked && sources.every(source => source.units !== null && source.held.unusable === source.units)) { const { totals } = snapshot, rows = liquid(snapshot), one = amountIn(w, rows), worth = totals.walletUsd === null ? null : usd(w, totals.walletUsd);
    return [title(w.t('Outside FloFi: {0}{1}', one && worth ? atLeast(w, whole, w.t('{0}, worth {1}', one, worth)) : one || worth ? atLeast(w, whole, (one ?? worth)!) : assetNames(w, scope), one || !worth ? place : where)), ...tokenTable(w, snapshot, rows, false), ...lines(elsewhere), ...apart(context)]; }
  const symbol = (source: BalanceSource) => shownInert(source.asset.symbol, 20) ?? w.t('unnamed token'), amount = (units: bigint, source: BalanceSource) => `${formatTokenAmount(units.toString(), source.asset.decimals, w.language)} ${symbol(source)}`;
  const many = several(report.snapshot), at = (source: BalanceSource) => `${networkName(source.network)}${many ? ` · ${walletOf(report.snapshot, source.wallet)}` : ''}`;
  const check = scope.amount === undefined ? null : checkOf(context, sources, coversAll(report, scope) && !overview.gaps.includes('NETWORK_NOT_READ')), first = check ? checkedTitle(context, check, amount, at, place) : null;
  const usable = sources.filter(source => source.free === null || source.free > 0n || source.held.unknown > 0n).toSorted((a, b) => { const [x, y] = [a.freeCents ?? -1n, b.freeCents ?? -1n]; return x === y ? 0 : x > y ? -1 : 1; }), shown = usable.slice(0, LISTED);
  const rows = table([w.t('Token'), w.t('Network'), w.t('Available'), w.t('Value')], ['l', 'l', 'r', 'r'], shown.map(source => [nameOf(w, source), at(source), source.free === null || source.free === 0n ? w.t('not known') : amount(source.free, source),
    source.freeCents === null || source.free === 0n ? w.t('no value') : usd(w, centsText(source.freeCents))]));
  const group = asked ? assetBalances(sources) : [], one = group.length === 1 && group[0]!.free !== null && group[0]!.free > 0n ? amount(group[0]!.free, group[0]!.sources[0]!) : null, total = overview.availableUsd;
  // An amount needs no price to be whole.
  const less = overview.gaps.some(gap => MAY_BE_LESS.has(gap)), more = !coversAll(report, scope) || overview.gaps.some(gap => !MAY_BE_LESS.has(gap) && !(one && gap === 'NO_PRICE')), figure = one ? total === null ? one : w.t('{0}, worth {1}', one, usd(w, total)) : total === null ? null : usd(w, total);
  const heading = figure === null ? w.t(overview.gaps.length === 1 && overview.gaps[0] === 'NO_PRICE' ? 'What is in your wallets has no value to show{0}' : 'What you can use could not be confirmed{0}', where)
    : w.t(less && more ? 'Available, of what was checked: {0}{1}' : less ? 'Available in your wallets: up to {0}{1}' : more ? 'Available in your wallets: at least {0}{1}' : 'Available in your wallets: {0}{1}', figure, one ? place : where);
  return [title(first ?? heading), ...rows, ...lines([...usable.length > shown.length ? [w.t('…and {0} more.', String(usable.length - shown.length))] : [], ...heldLines(context, overview, amount, at), ...elsewhere,
    ...check?.verdict === 'ENOUGH' ? [w.t('Estimate, before fees and the simulation.')] : []]), ...apart(context)];
}
type Checked = NonNullable<ReturnType<typeof spendCheck>>;
const VERDICTS = ['ENOUGH', 'UNKNOWN', 'SPLIT', 'NOT_ENOUGH'] as const;
/** Whether an amount can be used: of the asset itself when it is there, and of a wrapped form of it only when it is not. Each asset by itself, because one operation takes one of them. */
function checkOf({ scope }: Context, sources: readonly BalanceSource[], whole: boolean): Checked | null {
  const exact = sources.filter(source => source.asset.symbol.toUpperCase() === scope.assets?.[0]), checks = assetBalances(exact.length ? exact : sources).flatMap(group => spendCheck(group.sources, scope.amount!, whole) ?? []);
  return checks.toSorted((a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict))[0] ?? null;
}
/** The same in one line. One operation takes from one wallet on one network, so what several have together is told apart from what can be used. */
function checkedTitle({ w, scope }: Context, { verdict, sources }: Checked, amount: (units: bigint, source: BalanceSource) => string, at: (source: BalanceSource) => string, place: string): string {
  const [best] = sources, asked = `${formatPlain(scope.amount!, w.language)} ${assetNames(w, scope)}`, found = best ? `${formatPlain(scope.amount!, w.language)} ${nameOf(w, best)}` : asked;
  if (verdict === 'ENOUGH') return w.t('You can use {0}: {1} free on {2}', found, amount(best!.free!, best!), at(best!));
  if (verdict === 'SPLIT') return w.t('You have {0} available, but not in one place{1}', found, place);
  return w.t(verdict === 'NOT_ENOUGH' ? 'You do not have {0} available{1}' : 'FloFi could not confirm that you have {0} available{1}', asked, place);
}
const formatPlain = (amount: string, language: Language) => { const [whole = '0', fraction = ''] = amount.split('.'); return formatTokenAmount(`${whole}${fraction}`.replace(/^0+(?=\d)/, ''), fraction.length, language); };
const HELD_TEXT: Readonly<Partial<Record<HeldPart, string>>> = { reserved: 'Reserved: {0}.', networkFees: 'Network fees: {0}.', frozen: 'Frozen: {0}.', unusable: 'Outside FloFi: {0}.' };
/** What is not free, each amount with its reason, and what is on its way. Bitcoin has its own lines (`bitcoinLines`). */
function heldLines({ w, report }: Context, { sources, gaps, inTransit }: BalanceOverview, amount: (units: bigint, source: BalanceSource) => string, at: (source: BalanceSource) => string): string[] {
  const few = (items: readonly string[]) => items.slice(0, 6).join('; ') + (items.length > 6 ? '; …' : ''), coins = sources.filter(source => source.network !== 'bitcoin'), out: string[] = [];
  // A token that shows another amount than the one that moves is said as it is shown, or by its name alone.
  const said = (source: BalanceSource, units: bigint) => source.shown === undefined ? amount(units, source) : source.shown === null ? shownInert(source.asset.symbol, 20) ?? w.t('unnamed token') : amount(BigInt(source.shown), source);
  for (const [part, text] of Object.entries(HELD_TEXT)) { const held = (part === 'unusable' ? sources : coins).filter(source => source.held[part as HeldPart] > 0n); if (held.length) out.push(w.t(text, few(held.map(source => `${said(source, source.held[part as HeldPart])} · ${at(source)}`)))); }
  const moving = inTransit.flatMap(item => { const asset = report.snapshot.rows.find(row => row.asset.key === item.asset)?.asset, to = item.to === null ? '' : ` → ${networkName(item.to)}`;
    return asset ? [`${formatTokenAmount(item.units, asset.decimals, w.language)} ${shownInert(asset.symbol, 20) ?? w.t('unnamed token')} · ${networkName(item.from)}${to}`] : [`${networkName(item.from)}${to}`]; });
  if (moving.length) out.push(w.t('In transit: {0}.', few(moving)));
  const unproven = [...new Set(sources.filter(source => source.gap === 'WALLET_NOT_PROVEN').map(source => walletOf(report.snapshot, source.wallet)))];
  if (gaps.includes('OPERATION_UNSETTLED')) out.push(w.t('An operation is still being confirmed.'));
  if (gaps.includes('HOLDS_NOT_READ')) out.push(w.t('Open operations not checked.'));
  if (unproven.length) out.push(w.t('Verify or link this wallet: {0}.', unproven.join(', ')));
  return out;
}
function bodyOf(context: Context): Piece[] {
  const { w, part, scope } = context, { snapshot } = part, where = scopeText(w, snapshot, scope), groups = snapshotGroups(snapshot), wallets = [...new Set(snapshot.coverage.networks.map(item => item.wallet))];
  switch (scope.ask) {
    case 'BALANCE': return scope.assets?.length ? balancePieces(context) : [title(haveText(context)), totalCard(context)];
    case 'HOLDINGS': {
      const rows = liquid(snapshot), { shown, rest } = cut(w, rows, LISTED), defi = signedCents(snapshot.totals.defiUsd) ?? 0n;
      return [title(rows.length ? w.t('Your tokens{0}', where) : w.t(context.whole ? 'No tokens were found in your wallets{0}' : 'No tokens were found in what could be read{0}', where)), ...tokenTable(w, snapshot, shown, true),
        ...lines([...rest, ...defi > 0n ? [w.t('Also in DeFi positions: {0}.', usd(w, centsText(defi)))] : []])];
    }
    case 'NETWORKS': return [title(haveText(context)), ...networkBars(w, snapshot), ...table([w.t('Network'), w.t('Value'), w.t('Share')], ['l', 'r', 'r'],
      snapshot.allocation.byNetwork.map(share => [share.label, usd(w, share.valueUsd), formatAllocationShare(share.perMille, w.language)]))];
    case 'ALLOCATION': {
      if (scope.assets?.length) return balancePieces(context);
      const shares = snapshot.allocation.byAsset, top = shares.slice(0, 3).reduce((sum, share) => sum + share.perMille, 0);
      return [title(haveText(context)), ...assetBars(w, snapshot), ...networkBars(w, snapshot), ...lines(shares.length ? [shares.length > 3 ? w.t('The largest token is {0} of the assets that have a price, and the three largest {1}.', formatAllocationShare(shares[0]!.perMille, w.language), formatAllocationShare(top, w.language))
        : w.t('The largest token is {0} of the assets that have a price.', formatAllocationShare(shares[0]!.perMille, w.language))] : [])];
    }
    case 'WALLETS': return walletPieces(context, wallets);
    case 'POSITIONS': return positionPieces(context, 14);
    case 'DEBT': return debtPieces(context);
    case 'AVAILABLE': return availablePieces(context);
    case 'UNPRICED': {
      const { shown, rest } = cut(w, [...groups.unpriced, ...groups.marked], LISTED);
      return [title(shown.length ? w.t('Without a price{0}', where) : w.t('Every balance that was read has a price{0}', where)), ...table([w.t('Token'), w.t('Where'), w.t('Balance'), w.t('Why')], ['l', 'l', 'r', 'l'],
        shown.map(row => [nameOf(w, row), whereOf(w, snapshot, row, row.kind !== 'LIQUID'), amountOf(w, row), w.t(UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])])), ...lines([...rest, ...shown.length ? [w.t('None of these is in your total.')] : []])];
    }
    case 'FEES': {
      const { shown, rest } = cut(w, groups.collectable, 12), uncounted = groups.marked.filter(row => row.kind === 'REWARD' && held(row)).length, total = rowsTotal(groups.collectable), all = context.whole && collectablePart(snapshot).complete;
      return [title(shown.length ? total === null ? w.t('Fees and rewards to collect{0}', where) : w.t('Fees and rewards to collect: {0}{1}', atLeast(w, all, usd(w, total)), where)
        : w.t(all ? 'No fees or rewards to collect were found{0}' : 'No fees or rewards were found in what could be read{0}', where)),
        ...table([w.t('Position'), w.t('Balance'), w.t('Value')], ['l', 'r', 'r'], shown.map(row => [whereOf(w, snapshot, row), amountOf(w, row), valueOf(w, row)])),
        ...lines([...rest, ...groups.collectable.some(row => row.waiting) ? [w.t('The protocol does not let some of these rewards be claimed yet.')] : [], ...uncounted ? [w.t('Rewards in tokens FloFi does not count: {0}.', String(uncounted))] : [], ...rewardsUnreadText(snapshot).map(item => phrase(w, item)),
          ...shown.length ? [w.t('They are not part of your total until you collect them.')] : []])];
    }
    case 'BEST_RATE': return ratePieces(context);
    case 'OVERVIEW': {
      const rows = liquid(snapshot), { shown, rest } = cut(w, rows, 10), placed = cutPositions(w, positions(snapshot), 8);
      return [title(haveText(context)), totalCard(context), ...networkBars(w, snapshot), ...assetBars(w, snapshot), ...tokenTable(w, snapshot, shown, true), ...lines(rest),
        ...placed.shown.length ? [paragraph(w.t('DeFi positions')), ...positionTable(w, snapshot, placed.shown), ...lines([...placed.rest, ...risks(w, snapshot)])] : [], ...wallets.length > 1 ? walletTable(context, snapshot, wallets) : []];
    }
    default: return [title(haveText(context)), totalCard(context), ...wallets.length > 1 ? walletTable(context, snapshot, wallets) : [], ...networkBars(w, snapshot)];
  }
}
/** BUILD-BITCOIN-WALLET-005 (P07): asked about bitcoin, or about what can be used: what the mempool would change and what of the native balance can be spent, over every wallet that was read. */
function bitcoinLines({ w, scope, report }: Context): Piece[] {
  const chosen = (index: number) => scope.wallet === undefined || (typeof scope.wallet === 'number' ? index + 1 === scope.wallet : report.snapshot.wallets[index]?.origin === (scope.wallet === 'OTHERS' ? 'ACCOUNT' : 'CONNECTED'));
  const held = (report.snapshot.bitcoin ?? []).filter(item => chosen(item.wallet)), elsewhere = Boolean(scope.protocols?.length || scope.networks?.length && !scope.networks.includes('bitcoin'));
  if (!held.length || elsewhere || !(scope.assets?.includes('BTC') || scope.networks?.includes('bitcoin') || scope.ask === 'AVAILABLE' && !scope.assets)) return [];
  // FloFi's own Bitcoin wallet only receives, so it has no part to spend; a wallet that could not be read leaves the parts unknown, and that is said where they are read at all.
  const list = held.filter(item => item.code !== 'BITCOIN_WALLET_SIGNING_UNAVAILABLE'), unread = w.place === 'WEB' && list.some(item => item.spendableSats === null);
  const amount = (sats: bigint) => `${sats < 0n ? '−' : ''}${formatTokenAmount((sats < 0n ? -sats : sats).toString(), 8, w.language)} BTC`, of = (part: Parameters<typeof holdingsTotal>[1]) => holdingsTotal(list, part);
  const pending = holdingsTotal(held, 'pendingSats')!, spendable = of('spendableSats'), reserved = of('reservedSats'), kept = of('protectedSats');
  return lines([...pending === 0n ? [] : [w.t('Native bitcoin waiting to confirm: {0}. It is not in these figures yet.', amount(pending))],
    ...unread ? [w.t('What you can spend of your native bitcoin could not be read now.')] : [],
    ...spendable === null || !list.length ? [] : [w.t('Native bitcoin you can spend now: {0}.', amount(spendable))], ...reserved ? [w.t('Reserved by your transfers in progress: {0}.', amount(reserved))] : [],
    ...kept ? [w.t('Protected or in use, because it is being spent, carries another asset or is not verified yet: {0}.', amount(kept))] : []]);
}
/** The gaps a person cannot act on, whose names one line holds. */
const UNREAD: ReadonlySet<string> = new Set([SNAPSHOT_TEXT.networks, SNAPSHOT_TEXT.networksPartly, SNAPSHOT_TEXT.tokensPartly, SNAPSHOT_TEXT.protocols, SNAPSHOT_TEXT.protocolsPartly, SNAPSHOT_TEXT.protocolsOff, SNAPSHOT_TEXT.receipts, SNAPSHOT_TEXT.networksOff]);
/** What is missing from the figures, in as few words as name it, or what the person can do about it. A whole answer carries no note at all (owner request of 2026-12-23). */
function notesOf({ w, scope, report, part }: Context): string[] {
  const { snapshot } = part, defi = POSITION_ASKS.has(scope.ask) || Boolean(scope.protocols?.length), out: string[] = [], bitcoin = (!scope.networks || scope.networks.includes('bitcoin')) && !scope.protocols && (!scope.assets || scope.assets.includes('BTC')) && !defi;
  const gaps = [...snapshotGaps(snapshot), ...defi ? [] : networksOff(snapshot)], unread = [...new Set(gaps.filter(gap => UNREAD.has(gap.text)).flatMap(gap => String(gap.values[0] ?? '').split(', ')))].filter(Boolean);
  if (unread.length) out.push(w.t('Could not be read now: {0}.', unread.join(', ')));
  for (const gap of gaps) if (gap.text === SNAPSHOT_TEXT.unverified) out.push(w.t('Verify or link this wallet to see its DeFi positions: {0}.', String(gap.values[0])));
  for (const network of unheld(report.snapshot, scope)) out.push(network === 'bitcoin' && report.bitcoin === 'NOT_PROVEN' ? w.t('Your Bitcoin wallet could not be checked now.')
    : w.t('No wallet for {0} is connected or in your account.', networkName(network)));
  if (!scope.networks?.includes('bitcoin') && bitcoin && report.bitcoin === 'NOT_PROVEN') out.push(w.t('Your Bitcoin wallet could not be checked now.'));
  if (scope.assets?.includes('BTC') && report.bitcoin === 'NONE' && !report.snapshot.wallets.some(wallet => wallet.namespace === 'bip122')) out.push(w.t('No Bitcoin wallet is connected or in your account.'));
  if (scope.ask !== 'UNPRICED' && snapshot.coverage.unpricedCount) out.push(w.t('Balances without a price: {0}. Ask "show what has no price".', String(snapshot.coverage.unpricedCount)));
  if (report.omittedWallets) out.push(w.t('Wallets of your account not in this answer: {0}.', String(report.omittedWallets)));
  if (scope.protocols?.includes('Meteora DLMM')) out.push(w.t('Of Meteora, FloFi reads your positions in the SOL/USDC pool it works with, and no other pool.'));
  if (scope.ask === 'POSITIONS') out.push(w.place === 'WEB' ? w.t('For Jupiter Perps, ask "show my open perpetual positions".') : w.t('Jupiter Perps positions are not part of this.'));
  return out;
}
/** Networks the person named that none of their wallets here is on. */
function unheld(snapshot: PortfolioSnapshot, scope: PortfolioScopeAsk): readonly PortfolioNetwork[] {
  return scope.networks && !(scope.networks.length > 1 && PORTFOLIO_EVM_NETWORKS.every(key => scope.networks!.includes(key))) ? scope.networks.filter(key => !snapshot.coverage.networks.some(item => item.network === key)) : [];
}

/** Whether every wallet and network the question covers is in the report at all. */
function coversAll(report: PortfolioReport, scope: PortfolioScopeAsk): boolean {
  const bitcoin = (!scope.networks || scope.networks.includes('bitcoin')) && (!scope.assets || scope.assets.includes('BTC')) && !scope.protocols && !POSITION_ASKS.has(scope.ask);
  return !report.omittedWallets && !(bitcoin && report.bitcoin === 'NOT_PROVEN') && !unheld(report.snapshot, scope).length;
}
/** Whether everything the question covers was read and priced, the wallets left out included. */
const isWhole = (report: PortfolioReport, part: PortfolioPart, scope: PortfolioScopeAsk): boolean => part.snapshot.totals.complete && coversAll(report, scope);
/** The answer to a question from one read of the portfolio. The web form is FloFi's own Markdown with its cards; the other is plain lines, for a chat that shows text as written. */
export function portfolioReportText(asked: PortfolioScopeAsk, report: PortfolioReport, language: Language, place: PortfolioPlace): string {
  // A deployment that has Meteora off scans nothing of it. "You have none" would then be a guess.
  if (asked.protocols?.length && asked.protocols.every(name => name === 'Meteora DLMM') && report.snapshot.wallets.some(wallet => wallet.namespace === 'solana') && !report.snapshot.coverage.protocols.some(item => item.protocol === 'Meteora DLMM')) return portfolioUnreadText({ kind: 'PROTOCOL', name: 'Meteora' }, language);
  // BUILD-FLOFI-AVALANCHE-001: pools of Uniswap on Avalanche are not read at all, so there is nothing to say of them either.
  if (asked.protocols?.length && asked.protocols.every(name => name === 'Uniswap V3') && asked.networks?.length && asked.networks.every(name => name === 'avalanche')) return portfolioUnreadText({ kind: 'PROTOCOL', name: 'Uniswap V3 · Avalanche' }, language);
  const w: Writer = { language, place, t: (text, ...values) => values.length ? translate(language, text, ...values) : translate(language, text) }, count = report.snapshot.wallets.length;
  // "How much is in wallet 5?" of three: the wallets there are, never an empty total with nothing missing from it.
  const absent = typeof asked.wallet === 'number' && asked.wallet > count ? asked.wallet : null, scope: PortfolioScopeAsk = absent === null ? settled(asked) : { ask: 'WALLETS' }, part = portfolioPart(report.snapshot, scope);
  const context: Context = { w, scope, report, part, whole: isWhole(report, part, scope) };
  const before = absent !== null ? [w.t(count === 1 ? 'There is no wallet {0} in this answer: one wallet was read.' : 'There is no wallet {0} in this answer: {1} wallets were read.', ...count === 1 ? [String(absent)] : [String(absent), String(count)])] : asked.unserved ? [portfolioUnservedText(asked.unserved, language)] : [];
  const pieces = [...before.map(paragraph), ...bodyOf(context), ...bitcoinLines(context), ...lines(notesOf(context)), ...part.snapshot.mocked ? [paragraph(w.t('Test data: these balances or prices come from a test, not from the public network.'))] : []];
  return pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain).filter(Boolean).join('\n\n');
}
/** Said first, above the whole: what the question asked for and no report does. */
const UNSERVED = { EXCLUDED: 'FloFi cannot leave a part out of a total, so this is everything you have, part by part.', CONVERTED: 'FloFi shows values in US dollars only.',
  PAST: 'This is what you have now: FloFi does not show what you had on an earlier date.' } as const satisfies Record<NonNullable<PortfolioScopeAsk['unserved']>, string>;
/** `timed`: above price moves, performance or PnL, which are not a list of parts. */
export const portfolioUnservedText = (unserved: NonNullable<PortfolioScopeAsk['unserved']>, language: Language, timed = false): string =>
  translate(language, timed && unserved === 'EXCLUDED' ? 'FloFi cannot leave a part out here, so this is about everything you have.' : UNSERVED[unserved]);
/** The balances the answer numbered, by network and exact address, so "research the 2nd" or "sell 100 of the 3rd" mean exactly those. Empty when it numbered none. */
export function portfolioReportList(asked: PortfolioScopeAsk, report: PortfolioReport): readonly MarketTokenRef[] {
  const scope = settled(asked);
  if (scope.ask !== 'HOLDINGS' && scope.ask !== 'OVERVIEW') return [];
  return liquid(portfolioPart(report.snapshot, scope).snapshot).slice(0, scope.ask === 'HOLDINGS' ? LISTED : 10).filter(row => row.network !== 'bitcoin').map(row => {
    const chain = networkIdentity(row.network)!.chain, solana = row.network === 'solana';
    return { ...solana ? {} : { chain }, address: row.asset.address ?? (solana ? SOLANA_MAINNET_TOKENS.SOL.mint : 'native'), symbol: row.asset.symbol, name: row.asset.name, decimals: row.asset.decimals };
  });
}

// ── When there is no report ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const NEEDS = { ANY: 'Connect a wallet, or sign in to your FloFi account, to see this. FloFi reads your public balances: no signature is needed.', EVM: 'Connect your EVM wallet, or sign in to your FloFi account, to see what you have on {0}. FloFi reads your public balances: no signature is needed.',
  SOLANA: 'Connect your Solana wallet, or sign in to your FloFi account, to see what you have there. FloFi reads your public balances: no signature is needed.',
  BITCOIN: 'Sign in to your FloFi account and verify your Bitcoin wallet in Portfolio to see its balance here.' } as const;
/** The answer button under it, where the page can open its wallet selector. */
export const connectWalletOption = (language: Language): string => translate(language, 'Connect wallet');
/** What to connect for the question asked: the network it names, or any wallet. */
export function portfolioConnectText(scope: PortfolioScopeAsk, language: Language): string {
  const solana = scope.networks?.includes('solana') || scope.protocols?.length && scope.protocols.every(name => name !== 'Aave V3' && name !== 'Uniswap V3'), evm = (scope.networks ?? []).filter(key => PORTFOLIO_EVM_NETWORKS.includes(key));
  if (scope.networks?.length === 1 && scope.networks[0] === 'bitcoin') return translate(language, NEEDS.BITCOIN);
  if (evm.length && !solana && evm.length === scope.networks!.length && evm.length < PORTFOLIO_EVM_NETWORKS.length) return translate(language, NEEDS.EVM, evm.map(networkName).join(', '));
  return translate(language, solana && !evm.length && (scope.networks?.length ?? 1) === 1 ? NEEDS.SOLANA : NEEDS.ANY);
}
const FAILED: Readonly<Record<string, string>> = { PORTFOLIO_BUSY: 'Too many balance reads are running right now. Ask again in a minute.', PORTFOLIO_READ_TIMEOUT: 'Your balances did not arrive in time, so FloFi shows no figure. Ask again in a moment.' };
export const portfolioFailedText = (code: string, language: Language): string => translate(language, FAILED[code] ?? 'Your balances could not be read right now, so FloFi shows no figure. Ask again in a moment.');
/** A chat that may not read a portfolio at all: never told to connect a wallet, as it has none to connect. */
export const portfolioNotHereText = (language: Language): string => translate(language, 'This chat cannot read your portfolio. Open Portfolio in the FloFi app to see it.');
/** Said before a report where price moves and PnL are not read: they are asked of a price provider by wallet address, which that surface never does. */
export const portfolioHeldNowText = (language: Language): string => translate(language, 'This chat shows what you hold now, not price moves or PnL: ask for those in the FloFi app.');
/** In place of a line whose token name a message could not carry safely. */
export const portfolioLineLeftOutText = (language: Language): string => translate(language, 'A token whose name is not safe to send was left out here.');
/** A network or protocol FloFi does not read, said before any read is made. */
export function portfolioUnreadText(unread: NonNullable<PortfolioScopeAsk['unread']>, language: Language): string {
  return unread.kind === 'NETWORK' ? withAvalanche(translate(language, 'FloFi does not read balances on {0}. It reads Ethereum, Base, Arbitrum One, Robinhood Chain, Solana and Bitcoin.', unread.name))
    : translate(language, 'FloFi does not read positions on {0}, so anything you have there is in no total. It reads Aave V3, Uniswap V3, Orca, Raydium, Kamino Lend and Jupiter Lend.', unread.name);
}
