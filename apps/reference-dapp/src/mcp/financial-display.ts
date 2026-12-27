// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POST-257-HOTFIX-001 (P1-5): one canonical presentation of a preview's amounts for MCP hosts.
 *
 * `simulate_strategy` returned base units ("Amounts are integer native units of the named tokens"), so every host did its own decimal
 * conversion and rounding, and the same quote read differently in ChatGPT, Claude and FloFi. These lines are built with the shared display
 * rule of the FloFi app and Telegram (`formatDisplayTokenAmount`: six significant digits, `≈` only on an estimate, a minimum rounded down),
 * from facts the preview already carries. Presentation only: the exact facts stay in the result; nothing here is a new quote.
 */
import { formatDisplayTokenAmount, type DisplayLanguage } from '../domain/token-amount-display.ts';
import { markedRow, type PortfolioSnapshot, type SnapshotRow, type SnapshotShare } from '../domain/portfolio-snapshot.ts';
import { centsText, signedCents } from '../domain/portfolio-intelligence.ts';
import { availablePart, collectablePart, moneyText, networkName, rewardsUnreadText, riskText, snapshotGaps, snapshotGroups, snapshotHeadline, snapshotLimits, snapshotParts, UNPRICED_TEXT, walletFigures, walletsLeft, type Said, type SnapshotLeft,
  type SnapshotPart } from '../domain/portfolio-snapshot-text.ts';
import { formatAllocationShare, formatObservedAt, formatTokenAmount, shortAddress } from '../domain/wallet-portfolio.ts';
import { portuguesePortfolioPage } from '../i18n/pt-portfolio-page.ts';
import { untrustedText } from './market.ts';

type Facts = Readonly<Record<string, unknown>>;
const obj = (value: unknown): Facts => value && typeof value === 'object' && !Array.isArray(value) ? value as Facts : {};
const units = (value: unknown): string | null => typeof value === 'string' && /^[0-9]{1,78}$/.test(value) ? value
  : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
const decimals = (value: unknown): number | null => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 36 ? value : null;
const symbol = (value: unknown): string | null => typeof value === 'string' && /^[A-Za-z0-9.$_-]{1,24}$/.test(value) ? value : null;

const LABELS = {
  EN: { pay: 'You pay', receive: 'You receive (estimated)', minimum: 'Minimum received', provider: 'Route', bitcoinFee: 'Bitcoin network fee (estimated)',
    bitcoinDebit: 'Total debited from your Bitcoin wallet (estimated)', messagingFee: 'LayerZero messaging fee (paid separately, in the source network\'s native coin)' },
  PT: { pay: 'Você paga', receive: 'Você recebe (estimado)', minimum: 'Mínimo recebido', provider: 'Rota', bitcoinFee: 'Taxa da rede Bitcoin (estimada)',
    bitcoinDebit: 'Total debitado da sua carteira Bitcoin (estimado)', messagingFee: 'Taxa de mensagem da LayerZero (paga à parte, na moeda nativa da rede de origem)' },
} as const;

type Amounts = { readonly in: { readonly units: string; readonly decimals: number; readonly symbol: string }; readonly expected: string | null;
  readonly minimum: string | null; readonly out: { readonly decimals: number; readonly symbol: string }; readonly provider: string | null };

function amountsOf(kind: string, facts: Facts): Amounts | null {
  if (kind === 'SWAP_QUOTE') {
    const amount = units(facts.amountIn), inDecimals = decimals(facts.inputDecimals), outDecimals = decimals(facts.outputDecimals);
    const inSymbol = symbol(facts.inputSymbol), outSymbol = symbol(facts.outputSymbol);
    if (!amount || inDecimals === null || outDecimals === null || !inSymbol || !outSymbol) return null;
    return { in: { units: amount, decimals: inDecimals, symbol: inSymbol }, expected: units(facts.expectedOut), minimum: units(facts.minimumOut),
      out: { decimals: outDecimals, symbol: outSymbol }, provider: null };
  }
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a Bitcoin-origin quote carries the same quote facts (its Bitcoin network fee is added below).
  if (kind === 'CROSS_CHAIN_ROUTE' || kind === 'BITCOIN_ORIGIN_ROUTE') {
    const quote = obj(facts.quote), input = obj(quote.inputToken), output = obj(quote.outputToken);
    const amount = units(quote.inputAmount), inDecimals = decimals(input.decimals), outDecimals = decimals(output.decimals);
    const inSymbol = symbol(input.symbol), outSymbol = symbol(output.symbol);
    if (!amount || inDecimals === null || outDecimals === null || !inSymbol || !outSymbol) return null;
    return { in: { units: amount, decimals: inDecimals, symbol: inSymbol }, expected: units(quote.expectedOutput), minimum: units(quote.minimumOutput),
      out: { decimals: outDecimals, symbol: outSymbol }, provider: symbol(quote.provider) };
  }
  return null;
}

const MOCKED = { EN: 'Simulated with test data, not a live quote.', PT: 'Simulado com dados de teste, não é uma cotação real.' } as const;
const LENDING_LABELS = {
  EN: { protocol: 'Protocol', spends: 'Spends at most', receives: 'You receive (simulated)', minimum: 'Minimum received' },
  PT: { protocol: 'Protocolo', spends: 'Gasta no máximo', receives: 'Você recebe (simulado)', minimum: 'Mínimo recebido' },
} as const;
const LENDING_PROTOCOLS: ReadonlySet<unknown> = new Set(['Kamino Lend', 'Jupiter Lend']);
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend preview. Supply and repay state the most the wallet spends (`maximumSpend`, the
 * authorization ceiling, rounded up so it never reads lower than it is; a "Repay all" ceiling as well); borrow and withdraw state the simulated amount
 * received and the reviewed minimum (rounded down). Null when the facts are not of this shape.
 */
function lendingLines(facts: Facts, language: DisplayLanguage): readonly string[] | null {
  const asset = obj(facts.asset), assetDecimals = decimals(asset.decimals), assetSymbol = symbol(asset.symbol), label = LENDING_LABELS[language];
  const operation = facts.operation, protocol = LENDING_PROTOCOLS.has(facts.providerLabel) ? facts.providerLabel as string : null;
  if (assetDecimals === null || !assetSymbol || !protocol || !['supply', 'borrow', 'repay', 'withdraw'].includes(operation as string)) return null;
  const amount = (value: unknown, rounding: 'up' | 'down') => { const raw = units(value);
    return raw === null ? null : formatDisplayTokenAmount({ units: raw, decimals: assetDecimals }, { rounding, language, symbol: assetSymbol, marker: false }); };
  if (operation === 'supply' || operation === 'repay') {
    const spends = amount(facts.maximumSpend, 'up');
    return spends ? [`${label.protocol}: ${protocol}`, `${label.spends}: ${spends}`] : null;
  }
  const received = amount(facts.simulatedAmount, 'down'), minimum = amount(facts.minimumReceive, 'down');
  return received && minimum ? [`${label.protocol}: ${protocol}`, `${label.receives}: ${received}`, `${label.minimum}: ${minimum}`] : null;
}
/**
 * The lines a host shows for a preview, in EN and PT, or null when the preview carries no amounts of this shape. A host quotes the person's language
 * verbatim instead of converting base units itself. A mocked preview says so first (honest provenance on harness deployments).
 */
export function previewDisplay(kind: string, facts: unknown, provenance?: string): { readonly EN: readonly string[]; readonly PT: readonly string[] } | null {
  const en = previewLines(kind, facts, 'EN'), pt = previewLines(kind, facts, 'PT');
  if (!en || !pt) return null;
  return provenance === 'MOCKED' ? { EN: [MOCKED.EN, ...en], PT: [MOCKED.PT, ...pt] } : { EN: en, PT: pt };
}
function previewLines(kind: string, facts: unknown, language: DisplayLanguage): readonly string[] | null {
  if (kind === 'SOLANA_LENDING') return lendingLines(obj(facts), language);
  const amounts = amountsOf(kind, obj(facts));
  if (!amounts) return null;
  const label = LABELS[language], out = (value: string | null, rounding: 'nearest' | 'down') => value === null ? null
    : formatDisplayTokenAmount({ units: value, decimals: amounts.out.decimals }, { rounding, language, symbol: amounts.out.symbol });
  const lines = [`${label.pay}: ${formatDisplayTokenAmount({ units: amounts.in.units, decimals: amounts.in.decimals }, { rounding: 'nearest', language, symbol: amounts.in.symbol, marker: false })}`];
  const expected = out(amounts.expected, 'nearest'), minimum = out(amounts.minimum, 'down');
  if (expected) lines.push(`${label.receive}: ${expected}`);
  if (minimum) lines.push(`${label.minimum}: ${minimum}`);
  if (amounts.provider) lines.push(`${label.provider}: ${amounts.provider}`);
  // BUILD-NORA-002: a LayerZero route's messaging fee is paid outside the quote (the amounts above are not net of it): shown rounded up, never omitted.
  if (kind === 'CROSS_CHAIN_ROUTE') for (const f of Array.isArray(obj(facts).providerFees) ? obj(facts).providerFees as unknown[] : []) {
    const fee = obj(f), raw = units(fee.amount), feeDecimals = decimals(fee.decimals), feeSymbol = symbol(fee.symbol);
    if (fee.kind !== 'MESSAGING_FEE' || fee.included !== false || raw === null || feeDecimals === null || !feeSymbol) continue;
    lines.push(`${label.messagingFee}: ${formatDisplayTokenAmount({ units: raw, decimals: feeDecimals }, { rounding: 'up', language, symbol: feeSymbol, marker: false })}`);
  }
  // A Bitcoin-origin quote: FloFi's deposit fee at the observed fee rate and the total debit, in BTC (rounded up: never shown lower than planned).
  if (kind === 'BITCOIN_ORIGIN_ROUTE') {
    const fees = obj(obj(facts).fees), btc = (value: unknown) => { const raw = units(value);
      return raw === null ? null : formatDisplayTokenAmount({ units: raw, decimals: 8 }, { rounding: 'up', language, symbol: 'BTC', marker: false }); };
    const fee = btc(fees.bitcoinNetworkFeeSats), debit = btc(fees.totalDebitSats);
    if (fee) lines.push(`${label.bitcoinFee}: ${fee}`);
    if (debit) lines.push(`${label.bitcoinDebit}: ${debit}`);
  }
  return lines;
}

// ── A portfolio (BUILD-FLOFI-DEFI-INTELLIGENCE-001) ─────────────────────────────────────────────────────────────────────────────────
const PORTFOLIO_LABELS = {
  EN: { NET: 'Net worth', ASSETS: 'Assets found', NONE: 'Assets found', partial: ' (partial)', unknown: 'not known', wallet: 'In wallets', available: 'Available (estimate)', defi: 'In DeFi positions', debt: 'Debt', byNetwork: 'By network', byAsset: 'By asset',
    byProtocol: 'By protocol', byWallet: 'By wallet', others: 'Others', held: 'Wallet balances', deposited: 'Deposited', owed: 'Owed', unverified: 'Outside FloFi\'s list and not verified', hidden: 'Not counted, as suspected spam or with too little market',
    collectable: 'Fees and rewards to collect, not in the total', waiting: 'The protocol does not let some of these rewards be claimed yet.', locked: 'locked for good, not in the total', unpricedFees: 'Fees and rewards without a value', unpriced: 'Without a value', more: 'more', omitted: 'Linked wallets not in these figures', read: 'Read', reference: 'Reference values, not a quote.' },
  PT: { NET: 'Patrimônio líquido', ASSETS: 'Ativos encontrados', NONE: 'Ativos encontrados', partial: ' (parcial)', unknown: 'não se sabe', wallet: 'Em carteiras', available: 'Disponível (estimativa)', defi: 'Em posições DeFi', debt: 'Dívida', byNetwork: 'Por rede', byAsset: 'Por ativo',
    byProtocol: 'Por protocolo', byWallet: 'Por carteira', others: 'Outros', held: 'Saldos em carteiras', deposited: 'Depositado', owed: 'Devido', unverified: 'Fora da lista da FloFi e não verificados', hidden: 'Não contados, por suspeita de spam ou mercado muito pequeno',
    collectable: 'Taxas e recompensas a coletar, fora do total', waiting: 'O protocolo ainda não deixa resgatar algumas dessas recompensas.', locked: 'travada para sempre, fora do total', unpricedFees: 'Taxas e recompensas sem valor', unpriced: 'Sem valor', more: 'a mais', omitted: 'Carteiras vinculadas fora destes valores', read: 'Lido em', reference: 'Valores de referência, não é uma cotação.' },
} as const;
const PORTFOLIO_MOCKED = { EN: 'Test data, not a real portfolio.', PT: 'Dados de teste, não é um portfólio real.' } as const;
const SHOWN = 5;
/** Text that may hold a token's own name: data on one line, bounded, and never able to trip the output guard. */
const plain = (value: string, max = 40) => untrustedText(value, max) ?? '?';
/**
 * The lines a host shows for a portfolio, in EN and PT: the figures of the snapshot itself, in the words the FloFi app uses for them, so no host rounds, adds or converts
 * anything. A partial figure says so beside the figure. Token names are data written by strangers and pass `untrustedText`.
 */
export function portfolioDisplay(snapshot: PortfolioSnapshot, left: SnapshotLeft = {}): { readonly EN: readonly string[]; readonly PT: readonly string[] } {
  return { EN: portfolioLines(snapshot, left, 'EN'), PT: portfolioLines(snapshot, left, 'PT') };
}
function portfolioLines(snapshot: PortfolioSnapshot, left: SnapshotLeft, language: DisplayLanguage): readonly string[] {
  const label = PORTFOLIO_LABELS[language], headline = snapshotHeadline(snapshot, left), parts = snapshotParts(snapshot, left), groups = snapshotGroups(snapshot), money = (value: string | null) => moneyText(value, language);
  const words = (text: string) => language === 'PT' ? portuguesePortfolioPage[text] ?? text : text, say = (item: Said) => words(item.text).replace(/\{(\d)\}/g, (_, i: string) => plain(item.values[Number(i)] ?? '', 400));
  const figure = (part: SnapshotPart) => part.usd === null ? label.unknown : `${money(part.usd)}${part.complete ? '' : label.partial}`;
  const shares = (title: string, items: readonly SnapshotShare[], nameOf: (item: SnapshotShare) => string = item => plain(item.label)) => {
    const rest = items.slice(SHOWN), line = (name: string, valueUsd: string, perMille: number) => `${name} ${money(valueUsd)} (${formatAllocationShare(perMille, language)})`;
    return items.length ? [`${title}: ${[...items.slice(0, SHOWN).map(item => line(nameOf(item), item.valueUsd, item.perMille)),
      ...rest.length ? [line(label.others, centsText(rest.reduce((sum, item) => sum + (signedCents(item.valueUsd) ?? 0n), 0n)), rest.reduce((sum, item) => sum + item.perMille, 0))] : []].join(', ')}`] : [];
  };
  const named = (row: SnapshotRow) => `${plain(row.asset.symbol)} · ${networkName(row.network)}`;
  const rows = (title: string, list: readonly SnapshotRow[], lineOf: (row: SnapshotRow) => string) => list.length ? [`${title}: ${[...list.slice(0, SHOWN).map(lineOf), ...list.length > SHOWN ? [`${list.length - SHOWN} ${label.more}`] : []].join(', ')}`] : [];
  const amount = (row: SnapshotRow) => { const units = row.displayUnits === undefined ? row.units : row.displayUnits; return units === null ? label.unknown : formatTokenAmount(units, row.asset.decimals, language); };
  const reason = (row: SnapshotRow) => words(row.kind === 'RECEIPT' ? 'Stands for a position FloFi does not read' : UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE']), worth = (row: SnapshotRow) => row.valueUsd === null ? reason(row) : money(row.valueUsd);
  // An empty side of a position is nothing to say; a token FloFi does not count is in its own count below.
  const inKind = (...kinds: SnapshotRow['kind'][]) => snapshot.rows.filter(row => kinds.includes(row.kind) && !markedRow(row) && row.units !== '0');
  const available = availablePart(snapshot, left), kept = available.held.map(({ label: text, usd }) => `${words(text)} ${money(usd)}`);
  const readAt = formatObservedAt(snapshot.observedAt, language), collectable = collectablePart(snapshot, left), unpricedFees = groups.collectable.filter(row => row.valueUsd === null);
  return [...snapshot.mocked ? [PORTFOLIO_MOCKED[language]] : [],
    `${label[headline.kind]}: ${headline.usd === null ? label.unknown : `${money(headline.usd)}${headline.complete ? '' : label.partial}`}`, ...headline.why ? [say(headline.why)] : [],
    `${label.wallet}: ${figure(parts.wallet)} · ${label.defi}: ${figure(parts.defi)} · ${label.debt}: ${figure(parts.debt)}`,
    ...rows(label.held, groups.listed, row => `${amount(row)} ${named(row)} (${worth(row)})`), `${label.available}: ${figure(available)}${kept.length ? `. ${kept.join(' · ')}` : ''}${available.unsure.length ? `. ${available.unsure.map(say).join(' ')}` : ''}`,
    ...rows(label.deposited, inKind('SUPPLIED', 'LIQUIDITY'), row => `${amount(row)} ${named(row)} · ${row.protocol} (${worth(row)}${row.locked ? `, ${label.locked}` : ''})`), ...rows(label.owed, inKind('DEBT'), row => `${amount(row)} ${named(row)} · ${row.protocol} (${worth(row)})`),
    ...shares(label.byNetwork, snapshot.allocation.byNetwork), ...shares(label.byAsset, snapshot.allocation.byAsset), ...shares(label.byProtocol, snapshot.allocation.byProtocol, item => item.key === 'WALLET' ? label.wallet : plain(item.label)),
    ...snapshot.wallets.length > 1 ? [`${label.byWallet}: ${walletFigures(snapshot).map(item => `${shortAddress(item.wallet.address)} ${item.assetsUsd === null ? label.unknown : `${money(item.assetsUsd)}${item.complete ? '' : label.partial}`}`).join(', ')}`] : [],
    ...snapshot.risk.flatMap(risk => { const text = riskText(risk, language); return text ? [`${risk.protocol} · ${networkName(risk.network)}: ${text.map(say).join(' ')}`] : []; }),
    ...groups.collectable.length ? [`${label.collectable}: ${figure(collectable)}${groups.collectable.some(row => row.waiting) ? `. ${label.waiting}` : ''}`] : [], ...rewardsUnreadText(snapshot).map(say), ...rows(label.unpricedFees, unpricedFees, row => `${amount(row)} ${named(row)} · ${row.protocol} (${reason(row)})`),
    ...rows(label.unverified, groups.unverified, row => `${amount(row)} ${named(row)} (${worth(row)})`), ...groups.marked.length ? [`${label.hidden}: ${groups.marked.length}`] : [],
    ...rows(label.unpriced, groups.unpriced, row => `${named(row)} (${reason(row)})`), ...snapshotGaps(snapshot).map(say), ...left.omittedWallets ? [`${label.omitted}: ${left.omittedWallets}`] : [], ...walletsLeft({ ...left, omittedWallets: 0 }).map(say), ...snapshotLimits(snapshot).map(say),
    `${readAt ? `${label.read} ${readAt}. ` : ''}${label.reference}`];
}
