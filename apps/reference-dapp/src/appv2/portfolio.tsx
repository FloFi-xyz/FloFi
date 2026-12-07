// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useState } from 'react';
import { useLocale } from '../i18n/locale';
import type { ShellView } from '../components/app-shell';
import type { DashboardOverview } from '../components/dashboard/dashboard-view';
import { PositionResults, read as readPositions } from '../components/dashboard/defi-positions';
import { openAccount } from './account-dialog';
import { formatUsd, useSharedPortfolio } from './portfolio-store';
import { formatObservedAt, formatTokenAmount, holdingKey, portfolioSummary, priceObservedAt, shortAddress, sumUsd, type PortfolioHolding } from '../domain/wallet-portfolio';
import { positionsWalletKey, type DefiPosition, type PositionScan, type PositionWallet } from '../domain/defi-positions';
import { lendingPositionKey } from '../domain/solana-lending-positions';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import styles from './page.module.css';

/**
 * APPV2 — Portfolio ("/app/dashboard · Portfólio" board).
 *
 * Every figure is one the existing Dashboard already reads, from the same sources: the wallet's liquid balances and their verified prices
 * (`walletPortfolio`, as "Your wallet" reads them) and the wallet's DeFi position scans (`/api/dashboard/positions`, as "My DeFi Positions"
 * reads them). Nothing is priced, converted or estimated here: a value shown is the one the read returned, and a total is the exact sum of
 * returned values (`sumUsd`), said to be partial whenever a part has no value. A position's own controls are the existing ones, shown in
 * place when the card is opened; they only prepare a step in the Editor, as before.
 *
 * Kept from the existing page although the board does not draw them, because they are how the owner reaches a record that needs them: the
 * records that need the owner and the current execution (only when there is one), and the way to the execution history.
 *
 * Design gaps kept honest (owner decision 4):
 * - "Pedir para reposicionar / sacar" would send the position to the chat; what exists is the position's own actions, which prepare the step
 *   in the Editor. The card opens those.
 * - The board's "faixa ±10%" is not a figure any read returns; the card says whether the position is in range, as the scan reports it.
 * - Positions are scanned for one wallet at a time, as today; with more than one wallet the page says which one and lets the owner choose.
 */
type Wallets = NonNullable<ShellView['portfolio']>;
type Language = 'EN' | 'PT';

type Scans = { readonly wallets: readonly PositionWallet[] | null; readonly selected: PositionWallet | null; readonly scans: readonly PositionScan[] | null; readonly loading: boolean };
/** The wallets FloFi can scan and the scans of one of them: the existing reads, re-asked when a wallet proof changes or on Refresh. */
function usePositions(evm: string | null, solana: string | null, chosen: string | null) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion(value => value + 1);
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    return () => window.removeEventListener(WALLET_PROOF_CHANGED, changed);
  }, []);
  const key = JSON.stringify([evm, solana, version]);
  const [directory, setDirectory] = useState<{ readonly key: string; readonly wallets: readonly PositionWallet[] | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readPositions<readonly PositionWallet[]>(controller.signal).then(
      wallets => { if (!controller.signal.aborted) setDirectory({ key, wallets }); },
      () => { if (!controller.signal.aborted) setDirectory({ key, wallets: null }); });
    return () => controller.abort();
  }, [key]);
  const wallets = directory?.key === key ? directory.wallets : undefined;
  const selected = wallets?.find(wallet => positionsWalletKey(wallet) === chosen)
    ?? wallets?.find(wallet => wallet.address === evm?.toLowerCase() || wallet.address === solana) ?? (wallets?.length === 1 ? wallets[0]! : null) ?? null;
  const scanKey = selected ? `${key}|${positionsWalletKey(selected)}` : null;
  const [scanned, setScanned] = useState<{ readonly key: string; readonly scans: readonly PositionScan[] | null } | null>(null);
  useEffect(() => {
    if (!selected || !scanKey) return;
    const controller = new AbortController();
    void readPositions<readonly PositionScan[]>(controller.signal, selected).then(
      scans => { if (!controller.signal.aborted) setScanned({ key: scanKey, scans }); },
      () => { if (!controller.signal.aborted) setScanned({ key: scanKey, scans: null }); });
    return () => controller.abort();
  // `selected` is identified by `scanKey`.
  }, [scanKey]);
  const current = scanKey && scanned?.key === scanKey ? scanned : null;
  const state: Scans = { wallets: wallets ?? null, selected, scans: current?.scans ?? null, loading: wallets === undefined || Boolean(selected && !current) };
  return { ...state, unavailable: wallets === null || Boolean(current && current.scans === null), refresh: () => setVersion(value => value + 1) };
}

/**
 * What the scans as a whole can say: every scanned protocol was read (`complete`), some were not or only in part (`incomplete`), or none was
 * read at all (`unread`). A protocol that is not scanned for this wallet (`UNSUPPORTED`) is no gap in what was asked.
 */
export function positionScanState(scans: readonly Pick<PositionScan, 'status'>[]): 'complete' | 'incomplete' | 'unread' {
  const asked = scans.filter(scan => scan.status !== 'UNSUPPORTED');
  if (asked.every(scan => scan.status === 'COMPLETE')) return 'complete';
  return asked.some(scan => scan.status === 'COMPLETE' || scan.status === 'PARTIAL') ? 'incomplete' : 'unread';
}

/** One card: a plain position, or a lending position's rows together (as the existing list groups them). */
type Group = { readonly key: string; readonly scan: PositionScan; readonly rows: readonly DefiPosition[] };
function groupsOf(scans: readonly PositionScan[]): Group[] {
  const groups: Group[] = [];
  for (const scan of scans) {
    const lending = new Map<string, DefiPosition[]>();
    for (const position of scan.positions) {
      if (!position.lending) { groups.push({ key: `${scan.chain}:${scan.protocol}:${position.id}`, scan, rows: [position] }); continue; }
      const key = lendingPositionKey(position.lending.ref), rows = lending.get(key);
      if (rows) { rows.push(position); continue; }
      const created = [position];
      lending.set(key, created); groups.push({ key: `${scan.chain}:${scan.protocol}:${key}`, scan, rows: created });
    }
  }
  return groups;
}
/** The assets a position holds (never what it owes) that have an amount, with the fresh value each one's read returned (null: none). */
function heldValues(rows: readonly DefiPosition[], now: number): (string | null)[] {
  return rows.filter(row => row.type !== 'VARIABLE_DEBT').flatMap(row => row.assets.filter(asset => asset.units !== null && asset.units !== '0')
    .map(asset => asset.valuation && Date.parse(asset.valuation.expiresAt) > now ? asset.valuation.usd : null));
}
const RANGE = { IN_RANGE: ['success', 'In range'], BELOW_RANGE: ['attention', 'Out of range (below)'], ABOVE_RANGE: ['attention', 'Out of range (above)'] } as const;

function PositionCard({ group, now, language, wallet }: { group: Group; now: number; language: Language; wallet: Wallets }) {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const first = group.rows[0]!, liquidity = first.liquidity, lending = first.lending;
  const symbols = liquidity ? `${liquidity.token0.symbol}/${liquidity.token1.symbol}` : [...new Set(group.rows.flatMap(row => row.assets.map(asset => asset.symbol)))].join(' · ');
  const title = lending ? lending.label : `${group.scan.protocol} · ${symbols}`;
  const debt = group.rows.some(row => row.type === 'VARIABLE_DEBT' && row.assets.some(asset => asset.units !== '0'));
  const [tone, state] = liquidity ? liquidity.status === 'EMPTY' ? [undefined, 'No liquidity'] as const : liquidity.rangeState ? RANGE[liquidity.rangeState] : [undefined, 'Liquidity position'] as const
    : first.type === 'VARIABLE_DEBT' && !lending ? ['attention', 'Variable debt'] as const : debt ? ['attention', 'Supplied and borrowed'] as const : ['info', 'Deposited'] as const;
  const values = heldValues(group.rows, now), total = values.length && values.every(value => value !== null) ? sumUsd(values) : null;
  return <li className={styles.position} data-open={open || undefined}>
    <div className={styles.positionHead}><strong>{title}</strong><span className={styles.pill} data-tone={tone}>{tr(state)}</span></div>
    <span className={styles.monoLine}>{values.length === 0 ? group.scan.network : <>{total ? formatUsd(total, language) : tr('Valuation unavailable')} · {group.scan.network}</>}</span>
    <div><button type="button" className={styles.link} aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>{tr(open ? 'Hide details' : 'Details and actions')}</button></div>
    {/* The existing position view, whole: its amounts, facts, notices and the actions that prepare a step in the Editor. */}
    <div id={detailsId} className={styles.legacy} hidden={!open}>
      {open && <PositionResults scans={[{ ...group.scan, positions: group.rows }]} prepare={wallet.prepare} prepareLending={wallet.prepareLending}/>}
    </div>
  </li>;
}

export function PortfolioPage({ overview, wallet, label }: { overview: DashboardOverview; wallet: Wallets; label: string }) {
  const { t: tr, language: locale } = useLocale();
  const language: Language = locale === 'PT' ? 'PT' : 'EN';
  const { evm, solana } = wallet;
  const connected = Boolean(evm || solana);
  const assetsId = useId(), positionsId = useId(), needsId = useId(), currentId = useId();
  // The same answer the sidebar's wallet card shows; asked again here when it is older than a minute.
  const balances = useSharedPortfolio(evm, solana, 60_000);
  const [chosen, setChosen] = useState<string | null>(null);
  const positions = usePositions(evm, solana, chosen);
  // Valuations expire: the page re-reads the clock when the earliest one does, so an expired value is never shown as current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const future = (positions.scans ?? []).flatMap(scan => scan.positions.flatMap(position => position.assets.map(asset => asset.valuation ? Date.parse(asset.valuation.expiresAt) : 0))).filter(expiry => expiry > now);
    if (!future.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(...future) - Date.now()));
    return () => clearTimeout(timer);
  }, [positions.scans, now]);

  const { portfolio } = balances;
  const summary = portfolio ? portfolioSummary(portfolio) : null;
  const holdings = summary?.holdings ?? [];
  const addressOf = (holding: PortfolioHolding) => {
    const ecosystem = portfolio?.networks.find(network => network.id === holding.networkId)?.ecosystem;
    return portfolio?.accounts.find(account => account.ecosystem === ecosystem)?.address ?? null;
  };
  const groups = positions.scans ? groupsOf(positions.scans) : [];
  const held = groups.flatMap(group => heldValues(group.rows, now)), heldPriced = held.filter(value => value !== null).length;
  const inPositions = heldPriced ? sumUsd(held) : null;
  // Only positions the wallet holds are drawn. A protocol or network that could not be read gets no card of its own: one line says the scan is
  // incomplete (so "nothing found" is never read as "nothing held"), and a protocol that is not scanned for this wallet is not mentioned.
  const scanState = positionScanState(positions.scans ?? []);
  const pricesAt = portfolio ? formatObservedAt(priceObservedAt(portfolio), language) : null;
  const updated = portfolio ? formatObservedAt(portfolio.observedAt, language) : null;

  return <main id="workspace" className={styles.main} tabIndex={-1} aria-label={label}>
    <div className={styles.column}>
      <h1 className={styles.title}>{tr('Portfolio')}</h1>

      {!connected ? <p className={styles.state} role="status">{tr(overview.restoring ? 'Restoring wallet…' : 'Connect a wallet to see its balances.')}</p> : <>
        {overview.needs && <section className={styles.panel} aria-labelledby={needsId}>
          <div className={styles.panelHead}><h2 id={needsId} className={styles.panelTitle}>{tr('Needs you')}</h2>
            <span className={styles.pill} data-tone="attention" aria-label={tr(overview.needsCount === 1 ? '{0} record needs you' : '{0} records need you', overview.needsCount)}>{overview.needsCount}</span></div>
          <div className={`${styles.panelBody} ${styles.legacy}`}>{overview.needs}
            {overview.moreNeeds && <button type="button" className={styles.link} onClick={() => openAccount('history')}>{tr('View execution history')}</button>}</div>
        </section>}
        {overview.current && <section className={`${styles.panel} ${styles.menuPanel}`} aria-labelledby={currentId}>
          <div className={styles.panelHead}><h2 id={currentId} className={styles.panelTitle}>{tr('Current execution')}</h2></div>
          <div className={`${styles.panelBody} ${styles.legacy}`}>{overview.current}</div>
        </section>}

        <div className={styles.stats}>
          <div className={styles.stat} aria-busy={balances.loading}>
            <span className={styles.statLabel}>{tr('Total balance')}</span>
            <p className={styles.statValue}>{portfolio?.pricedTotalUsd ? formatUsd(portfolio.pricedTotalUsd, language) : '—'}</p>
            {portfolio && <p className={styles.statNote}>{portfolio.pricedTotalUsd !== null ? tr('Verified prices only')
              : holdings.length ? tr(portfolio.priceSource ? 'No verified USD price for these assets.' : 'USD values are unavailable on this deployment.') : null}</p>}
          </div>
          <div className={styles.stat} aria-busy={positions.loading}>
            <span className={styles.statLabel}>{tr('In DeFi positions')}</span>
            <p className={styles.statValue}>{inPositions ? formatUsd(inPositions, language) : '—'}</p>
            {positions.scans && held.length > 0 && <p className={styles.statNote}>{heldPriced === held.length ? tr('Verified prices only') : tr('{0} of {1} holdings priced', heldPriced, held.length)}
              {positions.selected && (positions.wallets?.length ?? 0) > 1 && <> · {shortAddress(positions.selected.address)}</>}</p>}
          </div>
          <div className={styles.stat}>
            <span className={styles.statLabel}>{tr('Wallets')}</span>
            <p className={styles.statValue}>{[evm, solana].filter(Boolean).length}</p>
          </div>
        </div>

        <section className={styles.panel} aria-labelledby={assetsId} aria-busy={balances.loading}>
          <div className={styles.panelHead}>
            <h2 id={assetsId} className={styles.panelTitle}>{tr('Assets')}</h2>
            <div className={styles.headActions}>
              {portfolio?.mocked && <span className={styles.pill} data-tone="attention">{tr('Test data (MOCKED)')}</span>}
              {(portfolio || balances.failed) && <button type="button" className={styles.outline} onClick={balances.refresh} disabled={balances.loading}>{tr(balances.loading ? 'Refreshing…' : balances.failed && !portfolio ? 'Retry' : 'Refresh')}</button>}
            </div>
          </div>
          {!portfolio ? <p className={styles.panelBody} role={balances.failed ? 'alert' : 'status'}>{tr(balances.failed ? 'Wallet balances are unavailable right now.' : 'Reading wallet balances…')}</p>
            : holdings.length === 0 ? <p className={styles.panelBody}>{tr(!summary!.read.length && !summary!.unavailable.length ? 'No network is enabled for balance reads on this deployment.'
              : summary!.read.length ? 'No balances found on the networks read.' : 'Wallet balances are unavailable right now.')}</p>
            : <div className={styles.tableWrap} tabIndex={0} role="region" aria-labelledby={assetsId}><table className={styles.table}>
              <thead><tr><th scope="col">{tr('Asset')}</th><th scope="col">{tr('Network')}</th><th scope="col">{tr('Wallet')}</th>
                <th scope="col" className={styles.end}>{tr('Quantity')}</th><th scope="col" className={styles.end}>{tr('Value')}</th></tr></thead>
              <tbody>{holdings.map(holding => {
                const address = addressOf(holding);
                return <tr key={holdingKey(holding)}>
                  <td title={holding.name}>{holding.symbol}</td>
                  <td>{holding.network}</td>
                  <td title={address ?? undefined}>{address ? shortAddress(address) : '—'}</td>
                  <td className={styles.end} data-code={holding.unavailableCode ?? undefined}>{holding.displayUnits === null ? tr('Unavailable') : formatTokenAmount(holding.displayUnits, holding.decimals, language)}</td>
                  <td className={styles.end}>{holding.valueUsd !== null ? formatUsd(holding.valueUsd, language) : '—'}</td>
                </tr>;
              })}</tbody>
            </table></div>}
          {portfolio && (balances.failed || summary!.unavailable.length > 0 || summary!.partial.length > 0 || portfolio.unpricedCount > 0 || portfolio.unlisted > 0 || (summary!.pricedCount > 0 && pricesAt)) && <div className={styles.panelFoot}>
            {balances.failed && <p className={styles.note} role="alert">{tr('Refresh failed. Showing the last available balances; try refreshing again.')}</p>}
            {summary!.unavailable.length > 0 && <p className={styles.note}>{tr('Some networks could not be read.')}</p>}
            {summary!.partial.length > 0 && <p className={styles.note}>{tr('Some token balances could not be read.')}</p>}
            {portfolio.unpricedCount > 0 && <p className={styles.note}>{tr(portfolio.priceSource ? 'Only assets with a verified Chainlink USD feed on this deployment are priced. Other assets show no value.' : 'USD values are unavailable on this deployment.')}</p>}
            {portfolio.unlisted > 0 && <p className={styles.note}>{tr(portfolio.unlisted === 1 ? '1 unlisted token not shown' : '{0} unlisted tokens not shown', portfolio.unlisted)}</p>}
            {summary!.pricedCount > 0 && pricesAt && <p className={styles.note}>{portfolio.holdings.some(holding => holding.price?.source === 'FIXTURE')
              ? tr('Prices: test fixture (MOCKED), observed {0}. Not market data.', pricesAt) : tr('Prices: Chainlink USD feeds on Base, observed {0}. Values are estimates, not quotes.', pricesAt)}
              {updated && <> {tr('Updated {0}', updated)}</>}</p>}
          </div>}
        </section>

        <section className={styles.section} aria-labelledby={positionsId} aria-busy={positions.loading}>
          <div className={styles.sectionHead}>
            <h2 id={positionsId} className={styles.panelTitle}>{tr('DeFi positions')}</h2>
            <div className={styles.headActions}>
              {(positions.wallets?.length ?? 0) > 1 && <label><span className={styles.srOnly}>{tr('Wallet to scan')}</span>
                <select className={styles.select} value={positions.selected ? positionsWalletKey(positions.selected) : ''} onChange={event => setChosen(event.target.value)}>
                  {!positions.selected && <option value="">{tr('Select a wallet')}</option>}
                  {positions.wallets!.map(item => <option key={positionsWalletKey(item)} value={positionsWalletKey(item)} title={item.address}>{item.namespace === 'solana' ? 'Solana' : 'EVM'} · {shortAddress(item.address)}</option>)}
                </select></label>}
              {!positions.loading && (positions.selected || positions.unavailable) && <button type="button" className={styles.outline} onClick={positions.refresh}>{tr(positions.unavailable ? 'Retry' : 'Refresh')}</button>}
            </div>
          </div>
          {positions.loading ? <p className={styles.state} role="status">{tr(positions.wallets ? 'Scanning DeFi positions…' : 'Checking wallets for DeFi positions…')}</p>
            : positions.wallets === null ? <p className={styles.state} role="alert">{tr('Wallets are temporarily unavailable.')}</p>
            : !positions.wallets.length ? <p className={styles.state} role="status">{tr('Verify or link this wallet to scan its DeFi positions.')}</p>
            : !positions.selected ? null
            : !positions.scans ? <p className={styles.state} role="alert">{tr('DeFi positions are temporarily unavailable.')}</p>
            : <>
              {groups.length > 0 ? <ul className={styles.positions}>{groups.map(group => <PositionCard key={group.key} group={group} now={now} language={language} wallet={wallet}/>)}</ul>
                : <p className={styles.state} role="status">{tr(scanState === 'unread' ? 'DeFi positions are temporarily unavailable.'
                  : scanState === 'incomplete' ? 'No positions found. Some scans could not be completed.' : 'No positions found in this scan.')}</p>}
              {groups.length > 0 && scanState !== 'complete' && <p className={styles.note} role="status">{tr('Some scans could not be completed.')}</p>}
            </>}
          <div className={styles.legacy}><details className="ux-details">
            <summary>{tr('Position scan coverage')}</summary>
            <ul>
              <li>{tr('Aave V3 on Ethereum, Base and Arbitrum One covers registered reserves and variable debt.')}</li>
              <li>{tr('Uniswap V3 covers up to 20 directly held position NFTs per network on Ethereum, Base, Arbitrum One and Robinhood Chain.')}</li>
              <li>{tr('Orca covers standalone positions on the registered SOL/USDC Whirlpool on Solana, with up to 40 candidate tokens checked. Bundles and other pools are outside this scan.')}</li>
              <li>{tr('Kamino Lend covers the wallet’s obligations on the Kamino Main Market, including ones opened outside FloFi. Obligations in an elevation group, Multiply or leverage obligations and other markets are shown read-only or reported, never managed.')}</li>
              <li>{tr('Jupiter Lend covers Earn deposits (jlTokens) for SOL, USDC and USDT and Borrow vault positions in the SOL/USDC and SOL/USDT vaults held by the wallet. Other vaults are outside this scan.')}</li>
              <li>{tr('Recorded unclaimed amounts can include withdrawn principal. Newly accrued fees and rewards are outside this scan.')}</li>
            </ul>
          </details></div>
        </section>

        {wallet.bitcoin && <div className={styles.legacy}>{wallet.bitcoin}</div>}

        {/* The execution history is a section of Minha conta in V2. */}
        <p className={styles.note}>
          {overview.executed !== null && <>{tr(overview.executedOne ? '{0} workflow executed' : '{0} workflows executed', overview.executed)} · </>}
          <button type="button" className={styles.link} onClick={() => openAccount('history')}>{tr('View execution history')}</button>
        </p>
      </>}
    </div>
  </main>;
}
