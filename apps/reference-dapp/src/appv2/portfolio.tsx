// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { lazy, Suspense, useEffect, useId, useMemo, useState } from 'react';
import { COINGECKO_API_URL } from '../domain/market-overview';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { keepPage, recallPage } from '../state/page-memory';
import { useProductBootstrap } from '../state/product-bootstrap';
import { useLocale } from '../i18n/locale';
import { useFloFiPrivy } from '../accounts/privy-context';
import type { ShellView } from '../components/app-shell';
import type { DashboardOverview } from '../components/dashboard/dashboard-view';
import { PositionResults, read as readPositions } from '../components/dashboard/defi-positions';
import { openAccount } from './account-dialog';
import { Dropdown } from './settings-select';
import { formatUsd, useSharedPortfolio, watchPortfolio } from './portfolio-store';
import { formatObservedAt, formatTokenAmount, holdingKey, partialValuation, portfolioSummary, priceObservedAt, shortAddress, sumUsd, type PortfolioHolding } from '../domain/wallet-portfolio';
import { positionsWalletKey, type DefiPosition, type PositionScan, type PositionWallet } from '../domain/defi-positions';
import { lendingPositionKey } from '../domain/solana-lending-positions';
import { positionValuation } from '../domain/liquidity-position-display';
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

/** The positions the DeFi section last showed for its wallet (`page-memory.ts`), drawn on the next visit while it is scanned again. */
type KeptPositions = { readonly wallets: readonly PositionWallet[]; readonly wallet: string; readonly scans: readonly PositionScan[] };
type Scans = { readonly wallets: readonly PositionWallet[] | null; readonly selected: PositionWallet | null; readonly scans: readonly PositionScan[] | null; readonly loading: boolean };
/** The wallets FloFi can scan and the scans of one of them: the existing reads, re-asked when a wallet proof changes or on Refresh. */
export function usePositions(evm: string | null, solana: string | null, chosen: string | null) {
  const [version, setVersion] = useState({ proof: 0, refresh: 0 });
  useEffect(() => {
    const changed = () => setVersion(value => ({ ...value, proof: value.proof + 1 }));
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    const stop = watchPortfolio(settled => { if (settled) changed(); });
    return () => { stop(); window.removeEventListener(WALLET_PROOF_CHANGED, changed); };
  }, []);
  // Wait for connector restoration before starting a scan. Discard both reads on wallet or session changes.
  const { conversationScope } = useProductBootstrap(), privy = useFloFiPrivy();
  // MASTER-003 P13: the FloFi account this page sees signed in (undefined while Privy restores it). The bootstrap's scope is the document's: only this one follows a
  // sign-in or a sign-out made in another tab, which starts from nothing as another wallet does. The first one known is adopted without a second scan.
  const user = privy && !privy.ready ? undefined : privy?.userId ?? null;
  const [seen, setSeen] = useState({ user, changes: 0 });
  const changes = user === undefined || user === seen.user || seen.user === undefined ? seen.changes : seen.changes + 1;
  if (user !== undefined && user !== seen.user) setSeen({ user, changes });
  const scope = evm || solana ? JSON.stringify([conversationScope, changes, evm?.toLowerCase(), solana, version.proof]) : null, key = scope && `${scope}|${version.refresh}`;
  // MASTER-003 P13: the scan of a wallet stays on screen while that same wallet is scanned again (Refresh, or the next visit to this page). Another wallet or session, a
  // wallet proof and an execution that settled (it may have changed a position: `revalidatePortfolio`) still start from nothing.
  const identity = user !== undefined && (evm || solana) ? JSON.stringify([conversationScope, user, evm?.toLowerCase(), solana]) : null;
  const [kept] = useState(() => recallPage<KeptPositions>('positions', identity));
  const [directory, setDirectory] = useState<{ readonly key: string; readonly scope: string; readonly wallets: readonly PositionWallet[] | null } | null>(kept && scope ? { key: '', scope, wallets: kept.wallets } : null);
  useEffect(() => {
    if (!scope || !key) return;
    const controller = new AbortController();
    void readPositions<readonly PositionWallet[]>(controller.signal).then(
      wallets => { if (!controller.signal.aborted) setDirectory({ key, scope, wallets }); },
      () => { if (!controller.signal.aborted) setDirectory({ key, scope, wallets: null }); });
    return () => controller.abort();
  }, [key]);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P09): Refresh reads the wallets again behind the ones shown, so the selector and the button do not leave under the
  // pointer. Another wallet, session or proof still discards them at once.
  const wallets = directory?.key === key ? directory.wallets : scope !== null && directory?.scope === scope ? directory.wallets ?? undefined : undefined;
  const selected = wallets?.find(wallet => positionsWalletKey(wallet) === chosen)
    ?? wallets?.find(wallet => wallet.address === evm?.toLowerCase() || wallet.address === solana) ?? (wallets?.length === 1 ? wallets[0]! : null) ?? null;
  const scanKey = selected ? `${key}|${positionsWalletKey(selected)}` : null;
  const [scanned, setScanned] = useState<{ readonly key: string; readonly scope: string; readonly wallet: string; readonly scans: readonly PositionScan[] | null } | null>(kept && scope ? { key: '', scope, ...kept } : null);
  useEffect(() => {
    if (!selected || !scanKey || !scope) return;
    const controller = new AbortController(), wallet = positionsWalletKey(selected);
    void readPositions<readonly PositionScan[]>(controller.signal, selected).then(
      scans => { if (!controller.signal.aborted) setScanned({ key: scanKey, scope, wallet, scans }); },
      () => { if (!controller.signal.aborted) setScanned({ key: scanKey, scope, wallet, scans: null }); });
    return () => controller.abort();
  // `selected` is identified by `scanKey`.
  }, [scanKey]);
  const current = scanKey && scanned?.key === scanKey ? scanned : null;
  // Only positions already found stay behind a new scan: "none found" is said by a finished scan, never by the last one.
  const last = !current && selected && scanned?.scope === scope && scanned.wallet === positionsWalletKey(selected) ? scanned.scans : null;
  const behind = last?.some(scan => scan.positions.length > 0) ? last : null;
  useEffect(() => {
    if (current?.scans && wallets && selected) keepPage<KeptPositions>('positions', identity, { wallets, wallet: positionsWalletKey(selected), scans: current.scans });
  }, [identity, current]);
  const state: Scans = { wallets: wallets ?? null, selected, scans: current ? current.scans : behind, loading: wallets === undefined || Boolean(selected && !current) };
  return { ...state, unavailable: wallets === null || Boolean(current && current.scans === null), refresh: () => setVersion(value => ({ ...value, refresh: value.refresh + 1 })) };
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
  // P03 (BUILD-FLOFI-PRODUCT-FIX-002): a position with some assets priced shows the priced part marked partial (never as the total), not "unavailable".
  const values = heldValues(group.rows, now);
  const valuation = positionValuation(group.rows.filter(row => row.type !== 'VARIABLE_DEBT').flatMap(row => row.assets), now);
  return <li className={styles.position} data-open={open || undefined}>
    <div className={styles.positionHead}><strong>{title}</strong><span className={styles.pill} data-tone={tone}>{tr(state)}</span></div>
    <span className={styles.monoLine}>{values.length === 0 ? group.scan.network : <>{valuation.kind === 'COMPLETE' ? formatUsd(valuation.usd, language)
      : valuation.kind === 'PARTIAL' ? tr('≈ {0} (partial)', formatUsd(valuation.usd, language)) : tr('Valuation unavailable')} · {group.scan.network}</>}</span>
    <div><button type="button" className={styles.link} aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>{tr(open ? 'Hide details' : 'Details and actions')}</button></div>
    {/* The existing position view, whole: its amounts, facts, notices and the actions that prepare a step in the Editor. */}
    <div id={detailsId} className={styles.legacy} hidden={!open}>
      {open && <PositionResults scans={[{ ...group.scan, positions: group.rows }]} prepare={wallet.prepare} prepareLending={wallet.prepareLending}/>}
    </div>
  </li>;
}

export function cloakSourceRevision(): string | null {
  const sha = process.env.FLOFI_CLOAK_REVISION;
  return sha && /^[a-f0-9]{40}$/.test(sha) ? sha : null;
}
/** BUILD-PRIVACY-003 B05: the verified CoinGecko prices Portfolio already read for SOL, USDC and USDT on Solana Mainnet. */
function privatePrices(holdings: readonly PortfolioHolding[]) {
  const prices: Partial<Record<'SOL' | 'USDC' | 'USDT', { usd: string; observedAt: string }>> = {};
  for (const holding of holdings) {
    if (holding.networkId !== 'solana' || holding.provenance !== 'PUBLIC_MAINNET' || !holding.price) continue;
    const symbol = holding.native && holding.symbol === 'SOL' ? 'SOL' : (['USDC', 'USDT'] as const).find(s => SOLANA_MAINNET_TOKENS[s].mint === holding.address);
    if (symbol) prices[symbol] = { usd: holding.price.usd, observedAt: holding.price.observedAt };
  }
  return prices;
}
// BUILD-PRIVACY-002: next.config.ts inlines FLOFI_CLOAK_REVISION as a literal, empty when disabled, so this
// branch and the Cloak module it imports are compiled out of every other build.
const PrivateBalancePanel = process.env.FLOFI_CLOAK_REVISION
  ? lazy(() => import('./private-balance').then(module => ({ default: module.PrivateBalancePanel }))) : null;

/** P01: the longest the balances wait for the first history answer of a visit before they are drawn anyway. */
const HISTORY_WAIT_MS = 3_000;
export function PortfolioPage({ overview, wallet, label }: { overview: DashboardOverview; wallet: Wallets; label: string }) {
  const { t: tr, language: locale } = useLocale();
  const language: Language = locale === 'PT' ? 'PT' : 'EN';
  const { evm, solana } = wallet;
  const revision = cloakSourceRevision();
  const [privateView, setPrivateView] = useState(false);
  useEffect(() => {
    // A handoff link opens the private view; so does the reload the private panel asked for (private-balance.tsx), once.
    const reloaded = (() => {
      try { const asked = sessionStorage.getItem('flofi.private-view') === '1'; sessionStorage.removeItem('flofi.private-view'); return asked; } catch { return false; }
    })();
    if (revision && (location.hash.startsWith('#cloak=') || reloaded)) setPrivateView(true);
  }, [revision]);
  const connected = Boolean(evm || solana);
  const assetsId = useId(), positionsId = useId(), needsId = useId(), currentId = useId();
  // The same answer the sidebar's wallet card shows; asked again here when it is older than a minute.
  const read = useSharedPortfolio(evm, solana, 60_000);
  // P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): until this visit's history read answers, the balances keep their existing reading
  // state, so "Needs you" (above them) arrives with them instead of pushing balances already drawn down. A revisit draws the remembered
  // history at once (no wait); a read that has not answered within HISTORY_WAIT_MS stops holding them back (it never delays them further).
  const [historyWaited, setHistoryWaited] = useState(false);
  // MASTER-003 P13: a wallet whose history already answered in this visit has nothing new to push the balances down with (a listed history is drawn at once, any other
  // answer draws nothing), so coming back draws the balances already known at once. A wallet proof forgets it: the next answer may list records.
  const identity = connected ? JSON.stringify([evm?.toLowerCase() ?? null, solana]) : null;
  const historyPending = connected && overview.loading && !historyWaited && recallPage<true>('history-wait', identity, Infinity) !== true;
  useEffect(() => { if (identity && !overview.loading) keepPage('history-wait', identity, true); }, [identity, overview.loading]);
  useEffect(() => {
    if (!historyPending) return;
    const timer = setTimeout(() => setHistoryWaited(true), HISTORY_WAIT_MS);
    return () => clearTimeout(timer);
  }, [historyPending]);
  const balances = historyPending ? { ...read, portfolio: null, loading: true, failed: false } : read;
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
  const summary = useMemo(() => portfolio ? portfolioSummary(portfolio) : null, [portfolio]);
  const holdings = summary?.holdings ?? [];
  const addressOf = (holding: PortfolioHolding) => {
    const ecosystem = portfolio?.networks.find(network => network.id === holding.networkId)?.ecosystem;
    return portfolio?.accounts.find(account => account.ecosystem === ecosystem)?.address ?? null;
  };
  const groups = useMemo(() => positions.scans ? groupsOf(positions.scans) : [], [positions.scans]);
  const held = groups.flatMap(group => heldValues(group.rows, now)), heldPriced = held.filter(value => value !== null).length;
  const inPositions = heldPriced ? sumUsd(held) : null;
  // Only positions the wallet holds are drawn. A protocol or network that could not be read gets no card of its own: one line says the scan is
  // incomplete (so "nothing found" is never read as "nothing held"), and a protocol that is not scanned for this wallet is not mentioned.
  const scanState = positionScanState(positions.scans ?? []);
  const coinGecko = holdings.some(h => h.price?.source === 'COINGECKO');
  const chainlink = holdings.some(h => h.price?.source === 'CHAINLINK');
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
            <span className={styles.statLabel}>{tr(portfolio && partialValuation(portfolio) ? 'Partial balance' : 'Total balance')}</span>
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

        {PrivateBalancePanel && revision && solana && <div className={styles.headActions} role="group" aria-label={language === 'PT' ? 'Saldos' : 'Balances'}>
          <button type="button" className={privateView ? styles.outline : styles.primary} aria-pressed={!privateView} onClick={() => setPrivateView(false)}>
            {language === 'PT' ? 'Saldo público' : 'Public balance'}</button>
          <button type="button" className={privateView ? styles.primary : styles.outline} aria-pressed={privateView} onClick={() => setPrivateView(true)}>
            {language === 'PT' ? 'Saldo privado' : 'Private balance'}</button>
        </div>}
        {PrivateBalancePanel && revision && solana && privateView ? <Suspense fallback={<p role="status">{language === 'PT' ? 'Carregando…' : 'Loading…'}</p>}>
          <PrivateBalancePanel address={solana} revision={revision} language={language} prices={privatePrices(holdings)}/>
        </Suspense> :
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
                  <td className={styles.end} title={holding.price?.source === 'COINGECKO' ? 'CoinGecko' : holding.price?.source === 'CHAINLINK' ? 'Chainlink' : undefined}>{holding.valueUsd !== null ? formatUsd(holding.valueUsd, language) : '—'}</td>
                </tr>;
              })}</tbody>
            </table></div>}
          {portfolio && (balances.failed || summary!.unavailable.length > 0 || summary!.partial.length > 0 || portfolio.unpricedCount > 0 || portfolio.unlisted > 0 || (summary!.pricedCount > 0 && pricesAt)) && <div className={styles.panelFoot}>
            {balances.failed && <p className={styles.note} role="alert">{tr('Refresh failed. Showing the last available balances; try refreshing again.')}</p>}
            {summary!.unavailable.length > 0 && <p className={styles.note}>{tr('Some networks could not be read.')}</p>}
            {summary!.partial.length > 0 && <p className={styles.note}>{tr('Some token balances could not be read.')}</p>}
            {portfolio.unpricedCount > 0 && <p className={styles.note}>{tr(portfolio.unpricedCount === 1 ? '1 holding has no available valuation.' : '{0} holdings have no available valuation.', portfolio.unpricedCount)}</p>}
            {portfolio.unlisted > 0 && <p className={styles.note}>{tr(portfolio.unlisted === 1 ? '1 unlisted token not shown' : '{0} unlisted tokens not shown', portfolio.unlisted)}</p>}
            {summary!.pricedCount > 0 && pricesAt && <p className={styles.note}>{portfolio.holdings.some(holding => holding.price?.source === 'FIXTURE')
              ? tr('Prices: test fixture (MOCKED), observed {0}. Not market data.', pricesAt) : coinGecko
                ? <>{tr('Prices observed {0}.', pricesAt)} {chainlink && 'Chainlink · '}<a className={styles.link} href={COINGECKO_API_URL} target="_blank" rel="noopener noreferrer">CoinGecko</a></>
                : tr('Prices: Chainlink USD feeds on Base, observed {0}. Values are estimates, not quotes.', pricesAt)}
              {updated && <> {tr('Updated {0}', updated)}</>}</p>}
          </div>}
        </section>}

        <section className={styles.section} aria-labelledby={positionsId} aria-busy={positions.loading}>
          <div className={styles.sectionHead}>
            <h2 id={positionsId} className={styles.panelTitle}>{tr('DeFi positions')}</h2>
            <div className={styles.headActions}>
              {/* BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P09): the product's own dropdown. It names itself: inside a `<label>`, picking an option would click it open again. */}
              {(positions.wallets?.length ?? 0) > 1 && <span className={styles.walletSelect}><Dropdown fill name={tr('Wallet to scan')}
                value={positions.selected ? positionsWalletKey(positions.selected) : ''} onChange={setChosen}
                options={[...positions.selected ? [] : [{ value: '', label: tr('Select a wallet') }], ...positions.wallets!.map(item => ({ value: positionsWalletKey(item),
                  label: `${item.namespace === 'solana' ? 'Solana' : 'EVM'} · ${shortAddress(item.address)}`, title: item.address }))]}/></span>}
              {/* Kept in place while a chosen wallet is scanned, so the selector does not move under the pointer: beside it, the button is always as wide as its longest word. */}
              {(positions.selected || positions.unavailable) && <button type="button" className={`${styles.outline}${(positions.wallets?.length ?? 0) > 1 ? ` ${styles.steady}` : ''}`} disabled={positions.loading} onClick={positions.refresh}>
                <span>{tr(positions.unavailable ? 'Retry' : positions.loading && positions.scans ? 'Refreshing…' : 'Refresh')}</span>
                {(positions.wallets?.length ?? 0) > 1 && <span aria-hidden="true">{tr('Refreshing…')}</span>}</button>}
            </div>
          </div>
          {positions.loading && !positions.scans ? <p className={styles.state} role="status">{tr(positions.wallets ? 'Scanning DeFi positions…' : 'Checking wallets for DeFi positions…')}</p>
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
          {/* V2 UX cleanup 001: the coverage is named, not explained (the scan itself is unchanged). */}
          <p className={styles.note}>{tr('Position coverage')}</p>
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
