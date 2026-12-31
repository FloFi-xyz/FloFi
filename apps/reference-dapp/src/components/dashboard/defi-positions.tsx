// SPDX-License-Identifier: AGPL-3.0-only
'use client';

import { TokenAmountText, TokenUnitsText } from '../token-amount-text';
import { displayTokenAmount } from '../../domain/token-amount-display';
import { createContext, useContext, useEffect, useId, useRef, useState, type Ref } from 'react';
import { claimNote } from '../../domain/claim-capabilities';
import { positionsWalletKey, type DefiPosition, type PositionAsset, type PositionReward, type PositionRewards, type PositionScan, type PositionScanNotice, type PositionWallet } from '../../domain/defi-positions';
import { lendingPositionActions, lendingPositionChoice, lendingPositionKey, lendingPositionTargets, type LendingPositionAction, type LendingPositionAmount,
  type LendingPositionTarget, type LendingPositionValue, type LendingPositionView } from '../../domain/solana-lending-positions';
import type { SolanaLendingInput } from '../../domain/solana-lending-authoring';
import { isSolanaPositionProtocol, type LiquidityPositionChoice, type LiquidityPositionView } from '../../domain/liquidity-positions';
import { liquidityPositionActions, liquidityPositionChoiceFor, liquidityPositionPoolOf } from '../../domain/liquidity-position-choice';
import type { LiquidityPositionPoolInput } from '../../domain/commands';
import { WALLET_PROOF_CHANGED } from '../../domain/wallet-proof-events';
import { formatObservedAt, formatTokenAmount, formatUsdValue, shortAddress } from '../../domain/wallet-portfolio';
import { useLocale } from '../../i18n/locale';
import { positionValuation, rangeDisplay, compactDecimal } from '../../domain/liquidity-position-display';
import { aaveMarketLink, lendingPositionLink, liquidityPositionLink, type ProtocolLink } from '../../domain/protocol-links';
import styles from './defi-positions.module.css';

/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the server scans two wallets at a time, and the same page's portfolio snapshot scans the person's wallets too (it is bounded to
 * 20 s). So "busy" is waited for, in few and growing steps, and only then said to be unavailable.
 */
const BUSY_WAITS_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000, 5_000, 6_000];
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
});
/** The position read (the wallet directory, or one wallet's scans). Exported for APPV2's Portfolio, which asks the same question the same way. */
export async function read<T>(signal: AbortSignal, wallet?: PositionWallet): Promise<T> {
  const ask = () => fetch('/api/dashboard/positions', { cache: 'no-store', credentials: 'same-origin', signal, ...wallet && { headers: { 'x-flofi-account': wallet.address } } });
  let response = await ask();
  for (const wait of BUSY_WAITS_MS) { if (response.status !== 429) break; await pause(wait, signal); response = await ask(); }
  const body = await response.json() as { readonly ok: boolean; readonly value: T };
  if (!response.ok || !body.ok) throw new Error('POSITION_SCAN_UNAVAILABLE');
  return body.value;
}

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: how a position action reaches the Editor. It only PREPARES the workflow (the owner's choice committed as
 * MANAGE_LIQUIDITY_POSITION and staged for Simulate) and returns why it could not (a code), or null. Nothing is simulated, reviewed or signed:
 * the owner still simulates, reviews and confirms in their wallet. `fresh` starts a new workflow first, on the owner's explicit click.
 */
export type PreparePosition = (choice: LiquidityPositionChoice, pool: LiquidityPositionPoolInput, fresh?: boolean) => string | null;
const PrepareContext = createContext<PreparePosition | null>(null);
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: how a Kamino Lend / Jupiter Lend position action reaches the Editor: the owner's choice (protocol, market,
 * amount, explicit position) is authored as that protocol's step and opened on the Canvas. It only PREPARES: nothing is simulated or signed here.
 * Returns why it could not (a code), or null. `fresh` starts a new workflow first, on the owner's explicit click.
 */
export type PrepareLendingPosition = (choice: SolanaLendingInput, fresh?: boolean) => string | null;
const PrepareLendingContext = createContext<PrepareLendingPosition | null>(null);

export function DefiPositions({ evm, solana, prepare, prepareLending }: { evm: string | null; solana: string | null; prepare?: PreparePosition | undefined;
  prepareLending?: PrepareLendingPosition | undefined }) {
  const { t } = useLocale();
  const heading = useId(), content = useId();
  const [ready, setReady] = useState(false);
  const [opened, setOpened] = useState(false);
  const [proofVersion, setProofVersion] = useState(0);
  useEffect(() => {
    setReady(true);
    const invalidate = () => setProofVersion(version => version + 1);
    window.addEventListener(WALLET_PROOF_CHANGED, invalidate);
    return () => window.removeEventListener(WALLET_PROOF_CHANGED, invalidate);
  }, []);
  return <section className="ux-panel" aria-labelledby={heading}>
    <h2 id={heading}><button type="button" className={styles.disclosure} disabled={!ready} aria-busy={!ready} aria-expanded={opened} aria-controls={content}
      onClick={() => setOpened(value => !value)}>{t('My DeFi Positions')}</button></h2>
    <div id={content} hidden={!opened}>
      {opened && <PrepareContext.Provider value={prepare ?? null}><PrepareLendingContext.Provider value={prepareLending ?? null}>
        <PositionsContent key={JSON.stringify([evm, solana, proofVersion])} evm={evm} solana={solana}/></PrepareLendingContext.Provider></PrepareContext.Provider>}
    </div>
  </section>;
}

function PositionsContent({ evm, solana }: { evm: string | null; solana: string | null }) {
  const { t } = useLocale();
  const [generation, setGeneration] = useState(0);
  const [directory, setDirectory] = useState<{ readonly generation: number; readonly wallets: readonly PositionWallet[] | null }>();
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void read<readonly PositionWallet[]>(controller.signal).then(
      wallets => { if (!controller.signal.aborted) setDirectory({ generation, wallets }); },
      () => { if (!controller.signal.aborted) setDirectory({ generation, wallets: null }); });
    return () => controller.abort();
  }, [generation]);

  if (!directory || directory.generation !== generation) return <p role="status">{t('Checking wallets for DeFi positions…')}</p>;
  const { wallets } = directory;
  if (!wallets) return <div role="alert"><p>{t('Wallets are temporarily unavailable.')}</p>
    <button type="button" className="ux-button ux-button-small" onClick={() => setGeneration(value => value + 1)}>{t('Retry')}</button></div>;
  if (!wallets.length) return <p role="status">{evm || solana ? t('Verify or link this wallet to scan its DeFi positions.')
    : t('Connect or link a wallet to view its DeFi positions.')}</p>;
  const selected = wallets.find(wallet => positionsWalletKey(wallet) === chosen) ??
    wallets.find(wallet => wallet.address === evm?.toLowerCase() || wallet.address === solana) ?? (wallets.length === 1 ? wallets[0] : undefined);
  const key = selected ? positionsWalletKey(selected) : '';
  return <div className={styles.content}>
    <p className="ux-panel-text">{t('DeFi positions are separate from liquid wallet balances. Supplied assets, liquidity and debt are shown individually.')}</p>
    <label className={styles.wallet}>{t('Wallet to scan')}
      <select value={key} onChange={event => setChosen(event.target.value)}>
        {!selected && <option value="">{t('Select a wallet')}</option>}
        {wallets.map(wallet => <option key={positionsWalletKey(wallet)} value={positionsWalletKey(wallet)} title={wallet.address}>
          {wallet.namespace === 'solana' ? 'Solana' : 'EVM'} · {shortAddress(wallet.address)}
        </option>)}
      </select>
    </label>
    {selected && <WalletPositions key={key} wallet={selected}/>}
    {/* V2 UX cleanup 001: the coverage is named, not explained (the scan itself is unchanged). */}
    <p className="ux-panel-text">{t('Position coverage')}</p>
  </div>;
}

function WalletPositions({ wallet }: { wallet: PositionWallet }) {
  const { t } = useLocale();
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<{ readonly generation: number; readonly scans: readonly PositionScan[] | null }>();
  // Keep the selected wallet's dependent fetch out of the server-action queue and discard answers for a previous wallet.
  useEffect(() => {
    const controller = new AbortController();
    void read<readonly PositionScan[]>(controller.signal, wallet).then(
      scans => { if (!controller.signal.aborted) setResult({ generation, scans }); },
      () => { if (!controller.signal.aborted) setResult({ generation, scans: null }); });
    return () => controller.abort();
  }, [wallet, generation]);
  const current = result?.generation === generation ? result : null;
  return <div aria-busy={!current} className={styles.content}>
    {!current ? <p role="status">{t('Scanning DeFi positions…')}</p> : <>
      {current.scans ? <PositionResults scans={current.scans}/> : <p role="alert">{t('DeFi positions are temporarily unavailable.')}</p>}
      <div><button type="button" className="ux-button ux-button-small" onClick={() => setGeneration(value => value + 1)}>
        {t(current.scans ? 'Refresh' : 'Retry')}</button></div>
    </>}
  </div>;
}

const stateLabel: Readonly<Record<Exclude<PositionScan['status'], 'COMPLETE'>, string>> = {
  PARTIAL: 'Partial scan. Some positions or amounts could not be read.',
  UNAVAILABLE: 'Position data temporarily unavailable.',
  UNSUPPORTED: 'Protocol unsupported on this network.',
  NETWORK_UNAVAILABLE: 'Network is unavailable for position reads on this deployment.',
};
const typeLabel = { SUPPLIED: 'Supplied', VARIABLE_DEBT: 'Variable debt', LIQUIDITY: 'Liquidity position' } as const;

/** A scan's rows in order: each plain row on its own, and each lending position's rows (supplied, debt) grouped under its one view. */
type PositionGroup = { readonly position: DefiPosition } | { readonly view: LendingPositionView; readonly rows: readonly DefiPosition[] };
function positionGroups(positions: readonly DefiPosition[]): PositionGroup[] {
  const groups: PositionGroup[] = [], lending = new Map<string, { view: LendingPositionView; rows: DefiPosition[] }>();
  for (const position of positions) {
    if (!position.lending) { groups.push({ position }); continue; }
    const key = lendingPositionKey(position.lending.ref), group = lending.get(key);
    if (group) { group.rows.push(position); continue; }
    const created = { view: position.lending, rows: [position] };
    lending.set(key, created); groups.push(created);
  }
  return groups;
}

export function PositionResults({ scans, prepare, prepareLending }: { scans: readonly PositionScan[]; prepare?: PreparePosition | undefined;
  prepareLending?: PrepareLendingPosition | undefined }) {
  const { t, language } = useLocale();
  const prepareFromContext = useContext(PrepareContext), prepareAction = prepare ?? prepareFromContext;
  const lendingFromContext = useContext(PrepareLendingContext), prepareLendingAction = prepareLending ?? lendingFromContext;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const future = scans.flatMap(scan => scan.positions.flatMap(position => position.assets.map(asset =>
      asset.valuation ? Date.parse(asset.valuation.expiresAt) : 0))).filter(expiry => expiry > now);
    if (!future.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(...future) - Date.now()));
    return () => clearTimeout(timer);
  }, [scans, now]);

  return <div className={styles.scans} aria-live="polite">
    {scans.map(scan => {
      const observedAt = formatObservedAt(scan.observedAt, language);
      return <section className="ux-panel" key={`${scan.chain}:${scan.protocol}`} aria-label={`${scan.protocol} · ${scan.network}`}>
        <div className="ux-panel-head"><h3>{scan.protocol} · {scan.network}</h3></div>
        {scan.provenance === 'MOCKED' && <p>{t('Test data (MOCKED)')}</p>}
        {scan.status === 'COMPLETE' ? !scan.positions.length && <p>{t('No positions found in this scan.')}</p>
          : <p>{t(stateLabel[scan.status])}</p>}
        {scan.notices?.map((notice, index) => <p key={`${notice.code}:${notice.position ?? index}`} className="ux-panel-text" data-scan-notice={notice.code}>
          <ScanNotice notice={notice} scan={scan}/></p>)}
        {observedAt && <p className="ux-panel-text">{t('Last scanned {0}', observedAt)}</p>}
        {scan.protocol === 'Aave V3' && scan.positions.length > 0 && <ProtocolLinkText link={aaveMarketLink(scan.chain)}/>}
        {scan.risk && <p className="ux-panel-text">
          {t('Health factor: {0}', formatTokenAmount(scan.risk.healthFactor, 18, language))} · {' '}
          {t('Liquidation threshold: {0}%', formatTokenAmount(scan.risk.liquidationThresholdBps, 2, language))}
        </p>}
        {!!scan.positions.length && claimWords(scan).map(text => <p key={text} className="ux-panel-text">{t(text)}</p>)}
        {!!scan.positions.length && <ul className="ux-list">{positionGroups(scan.positions).map(group => 'view' in group
          ? <LendingPositionItem key={lendingPositionKey(group.view.ref)} view={group.view} rows={group.rows} now={now} prepare={prepareLendingAction}/>
          : <li key={group.position.id} className={styles.row}>
            <strong>{t(typeLabel[group.position.type])}{group.position.type === 'LIQUIDITY' && <small> · {shortAddress(group.position.id)}</small>}</strong>
            {group.position.collateralEnabled === true && <small>{t('Enabled as collateral')}</small>}
            <ul>{group.position.assets.map(asset => <AssetLine key={asset.address} asset={asset} now={now}/>)}</ul>
            {group.position.type === 'LIQUIDITY' && group.position.liquidity && <LiquidityPositionFacts view={group.position.liquidity} assets={group.position.assets} rewards={group.position.rewards} locked={group.position.locked === true} now={now}
              prepare={prepareAction}/>}
          </li>)}</ul>}
      </section>;
    })}
  </div>;
}

/** What a protocol's section says of claiming, once: that its interest needs none, and, where a position is owed a reward FloFi does not claim, why. */
const claimWords = (scan: PositionScan): readonly string[] => { const due = scan.positions.some(({ rewards }) => rewards?.state === 'READ' && rewards.items.some(item => !/^0+$/.test(item.units)));
  return [claimNote(scan.protocol, 'BALANCE'), due ? claimNote(scan.protocol, 'REWARDS') : null].filter((text): text is string => text !== null); };
/** One asset of a row: its amount (or "amount unavailable", never 0), a fresh live Chainlink valuation or "Valuation unavailable", and recorded owed tokens. */
function AssetLine({ asset, now }: { asset: PositionAsset; now: number }) {
  const { t, language } = useLocale();
  const valuation = asset.valuation && Date.parse(asset.valuation.expiresAt) > now ? asset.valuation : null;
  return <li>
    <span title={asset.address}>{asset.units === null ? t('{0}: amount unavailable', asset.symbol) : <TokenUnitsText units={asset.units} decimals={asset.decimals} symbol={asset.symbol}/>}</span>
    {asset.units !== null && asset.units !== '0' && <small title={valuation ? t('Price observed {0}', formatObservedAt(valuation.observedAt, language) ?? '—') : undefined}>
      {valuation ? t('≈ {0} (Chainlink)', formatUsdValue(valuation.usd, language)) : t('Valuation unavailable')}
    </small>}
    {asset.recordedOwedUnits && <small title={displayTokenAmount({ units: asset.recordedOwedUnits, decimals: asset.decimals }, { language })?.exactText}>
      {t('{0} {1} recorded unclaimed', formatTokenAmount(asset.recordedOwedUnits, asset.decimals, language), asset.symbol)}</small>}
  </li>;
}

/** P05 (BUILD-FLOFI-PRODUCT-FIX-002): a discreet link to the protocol's own application, in a new tab, carrying no referrer or opener. */
export function ProtocolLinkText({ link }: { link: ProtocolLink | null }) {
  const { t } = useLocale();
  if (!link) return null;
  return <p className={styles.note}><a href={link.url} target="_blank" rel="noopener noreferrer" data-protocol-link={link.protocol}>{t('View on {0}', link.protocol)}</a></p>;
}

// ---------------------------------------------------------------------------------------------------------------- Solana lending (Kamino Lend, Jupiter Lend)
/** A scan's coverage limit or read failure, said plainly with its closed reference; never an empty "no positions". */
function ScanNotice({ notice, scan }: { notice: PositionScanNotice; scan: PositionScan }) {
  const { t } = useLocale();
  const known: Readonly<Record<string, string>> = {
    KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY: 'Only the standard Kamino Lend obligations (ids 0–3) could be checked: this RPC does not list obligations, so Multiply, leverage or other obligations may be missing.',
    KAMINO_LEND_POSITION_CLOSED: 'A Kamino Lend obligation closed while it was being read. Refresh to see the current positions.',
    KAMINO_LEND_STATE_CHANGED: 'A Kamino Lend obligation changed while it was being read. Refresh to see it.',
    KAMINO_LEND_RESERVE_UNREADABLE: 'A Kamino Lend obligation uses a reserve that could not be read, so it is not shown.',
    KAMINO_LEND_RESERVE_OUTSIDE_MARKET: 'A Kamino Lend obligation uses a reserve outside the Main Market, so it is not shown.',
    KAMINO_LEND_ELEVATION_GROUP_UNKNOWN: 'A Kamino Lend obligation uses an elevation group FloFi does not know, so it is not shown.',
    SOLANA_LENDING_RATES_UNAVAILABLE: 'Current rates could not be read; they are shown as unavailable.',
    SOLANA_LENDING_POSITION_UNREADABLE: 'A position could not be read in a form FloFi knows, so it is not shown.',
  };
  if (known[notice.code]) return <>{t(known[notice.code]!)}</>;
  if (notice.position) return <>{t('A position ({0}) could not be shown (reference {1}).', shortAddress(notice.position), notice.code)}</>;
  // Jupiter Lend Earn is read on its own: beside shown positions, an unread protocol-level part is the Borrow vault discovery.
  if (scan.protocol === 'Jupiter Lend' && scan.status === 'PARTIAL')
    return <>{t('Jupiter Lend Borrow vault positions could not be discovered (reference {0}). Earn deposits are shown when they could be read.', notice.code)}</>;
  return <>{t('Positions could not be read (reference {0}).', notice.code)}</>;
}
/** A percentage from basis points ("Unavailable" when it was not read). */
function useLendingFormat() {
  const { t, language } = useLocale();
  // Sign kept: a Jupiter Lend vault's negative rate magnifier is a real negative rate.
  const percent = (value: number | null) => value === null ? t('Unavailable') : `${value < 0 ? '−' : ''}${formatTokenAmount(String(Math.abs(value)), 2, language)}%`;
  const usd = (amount: string, up: boolean) => {
    const match = /^([0-9]+)\.([0-9]{6})$/.exec(amount);
    if (!match) return t('Unavailable');
    const micro = BigInt(match[1]!) * 1_000_000n + BigInt(match[2]!), cents = up ? (micro + 9_999n) / 10_000n : micro / 10_000n;
    if (micro === 0n) return language === 'PT' ? 'US$ 0,00' : '$0.00';
    return formatUsdValue(`${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`, language);
  };
  const value = (entry: LendingPositionValue | null, up = false, oracle?: string) => !entry ? t('Unavailable') : entry.kind === 'USD'
    ? (oracle ? t('{0} ({1} oracle)', usd(entry.amount, up), oracle) : usd(entry.amount, up))
    : <><TokenUnitsText units={entry.units} decimals={entry.decimals} symbol={entry.symbol}/>{oracle ? ` ${t('(vault oracle price)')}` : ''}</>;
  const amount = (entry: Pick<LendingPositionAmount, 'decimals' | 'symbol'>, units: string | null) => units === null ? t('Unavailable')
    : <TokenUnitsText units={units} decimals={entry.decimals} symbol={entry.symbol}/>;
  return { t, language, percent, value, amount };
}
export const lendingIdentifierLabel = { OBLIGATION: 'Obligation', LENDING_MARKET: 'Lending market', VAULT: 'Vault', POSITION: 'Position', POSITION_NFT: 'Position NFT',
  POSITION_MINT: 'Position NFT mint', SHARE_MINT: 'Share token (jlToken)', SHARE_ACCOUNT: 'Share account', SHARES: 'Shares', ELEVATION_GROUP: 'Elevation group' } as const;
export const lendingReadOnly = {
  ELEVATION_GROUP: 'Read-only: this obligation uses an elevation group (for example Multiply or a correlated-asset mode), which FloFi does not manage.',
  OBLIGATION_TYPE: 'Read-only: this is not a standard Kamino Lend obligation (for example Multiply or leverage), which FloFi does not manage.',
  RESERVE_NOT_SUPPORTED: 'Read-only: this obligation uses reserves outside FloFi’s registered SOL, USDC and USDT markets.',
  MARKET_NOT_SUPPORTED: 'Read-only: this market is outside FloFi’s registered markets.',
  POSITION_UNIDENTIFIED: 'Read-only: this position’s address could not be identified.',
  NOT_MANAGEABLE: 'Read-only: FloFi cannot prepare actions for this position.',
} as const;
export const lendingActionLabel = { SUPPLY: 'Add supply', BORROW: 'Borrow', REPAY: 'Repay', WITHDRAW: 'Withdraw', REPAY_ALL: 'Repay all', WITHDRAW_ALL: 'Withdraw all' } as const;

/**
 * One Kamino Lend obligation, Jupiter Lend Borrow vault position or Earn deposit: its supplied and borrowed rows, then its facts with protocol-native
 * labels (never an Aave health factor), freshness, identifiers and — for a manageable position, when the Editor hand-off is present — its actions.
 */
function LendingPositionItem({ view, rows, now, prepare }: { view: LendingPositionView; rows: readonly DefiPosition[]; now: number; prepare: PrepareLendingPosition | null }) {
  const { t } = useLocale();
  const earn = view.ref.kind === 'JUPITER_EARN';
  return <li className={styles.row} data-lending-position={view.ref.positionId}>
    <strong>{view.label}<small> · {shortAddress(view.ref.positionId)}</small></strong>
    {rows.map(row => <div key={row.id}>
      <span>{t(row.type === 'VARIABLE_DEBT' ? 'Borrowed (variable rate)' : earn ? 'Supplied (Earn)' : 'Supplied as collateral')}</span>
      {row.assets.length ? <ul>{row.assets.map(asset => <AssetLine key={asset.address} asset={asset} now={now}/>)}</ul>
        : <small>{t('No supplied or borrowed amounts in this position.')}</small>}
    </div>)}
    <LendingPositionFacts view={view} rewards={rows.find(row => row.rewards)?.rewards} prepare={prepare}/>
  </li>;
}
/** What the protocol's own program owes a position, apart from its principal, its interest and its fees. One that is owed nothing has no line, and one that could not be read says so. */
function RewardFacts({ rewards }: { rewards: PositionRewards | undefined }) {
  const { t } = useLocale();
  if (rewards?.state === 'UNREAD') return <div><dt>{t('Rewards to claim')}</dt><dd>{t('Unavailable')}</dd></div>;
  // None is left out. None that was recorded, where more may be due, is not known.
  const none = (item: PositionReward) => /^0+$/.test(item.units), due = rewards?.state === 'READ' ? rewards.items.filter(item => !none(item) || item.recorded) : [];
  return due.map(item => <div key={`${item.address}:${item.waiting ?? false}`}><dt>{t('Rewards to claim')}{item.waiting && <> · {t('not claimable yet')}</>}</dt>
    <dd title={item.address}>{none(item) ? <>— {item.symbol}</> : <>{item.recorded && '≥ '}<TokenUnitsText units={item.units} decimals={item.decimals} symbol={item.symbol}/></>}</dd></div>);
}
function LendingPositionFacts({ view, rewards, prepare }: { view: LendingPositionView; rewards: PositionRewards | undefined; prepare: PrepareLendingPosition | null }) {
  const { t, language, percent, value, amount } = useLendingFormat();
  const kamino = view.ref.kind === 'KAMINO_OBLIGATION', vault = view.ref.kind === 'JUPITER_VAULT', earn = view.ref.kind === 'JUPITER_EARN';
  const oracle = kamino ? 'Kamino Lend' : vault ? 'Jupiter Lend' : undefined;
  const hasDebt = view.borrowed.some(entry => entry.units === null || entry.units !== '0');
  const rates = formatObservedAt(view.ratesObservedAt, language);
  const risk = view.risk;
  return <div className={styles.liquidity} data-lending-facts={view.ref.kind}>
    <dl className={styles.facts}>
      {view.supplied.map((entry, i) => <div key={`supply:${i}:${entry.mint}`}><dt>{t('Supply rate (APR) · {0}', entry.symbol)}</dt><dd>{percent(entry.aprBps)}</dd></div>)}
      {view.supplied.filter(entry => entry.rewardsAprBps !== null).map((entry, i) => <div key={`rewards:${i}:${entry.mint}`}>
        <dt>{t('Rewards (APR, separate from the rate) · {0}', entry.symbol)}</dt><dd>{percent(entry.rewardsAprBps)}</dd></div>)}
      {view.borrowed.map((entry, i) => <div key={`borrow:${i}:${entry.mint}`}><dt>{t('Borrow rate (APR) · {0}', entry.symbol)}</dt><dd>{percent(entry.aprBps)}</dd></div>)}
      <RewardFacts rewards={rewards}/>
      <div><dt>{t('Collateral value')}</dt><dd>{earn ? t('Not collateral (an Earn deposit never backs a loan)') : value(view.collateralValue, false, oracle)}</dd></div>
      {!earn && <div><dt>{t('Outstanding debt')}</dt><dd>{value(view.debtValue, true, kamino ? oracle : undefined)}</dd></div>}
      {!earn && hasDebt && <div><dt>{t('Accrued interest')}</dt><dd>{t('Included in the debt shown (not reported separately)')}</dd></div>}
      {!earn && <div><dt>{t('Borrowing capacity (protocol limit)')}</dt><dd>{value(view.borrowCapacity, false, oracle)}</dd></div>}
      {risk.model === 'KAMINO_LTV' && <>
        <div><dt>{t('Loan-to-value (LTV)')}</dt><dd>{percent(risk.ltvBps)}</dd></div>
        <div><dt>{t('Max LTV (borrow limit)')}</dt><dd>{percent(risk.maxLtvBps)}</dd></div>
        <div><dt>{t('Liquidation LTV')}</dt><dd>{percent(risk.liquidationLtvBps)}</dd></div>
      </>}
      {risk.model === 'JUPITER_VAULT_RATIO' && <>
        <div><dt>{t('Debt ratio')}</dt><dd>{percent(risk.debtRatioBps)}</dd></div>
        <div><dt>{t('Max LTV (collateral factor)')}</dt><dd>{percent(risk.collateralFactorBps)}</dd></div>
        <div><dt>{t('Liquidation threshold')}</dt><dd>{percent(risk.liquidationThresholdBps)}</dd></div>
        <div><dt>{t('Liquidation max limit')}</dt><dd>{percent(risk.liquidationMaxLimitBps)}</dd></div>
      </>}
      {risk.model === 'NONE' && <div><dt>{t('Risk metric')}</dt><dd>{t('None: an Earn deposit is not collateral and has no debt')}</dd></div>}
      {view.supplied.map((entry, i) => <div key={`withdraw:${i}:${entry.mint}`}><dt>{t('Available to withdraw · {0}', entry.symbol)}</dt>
        <dd>{entry.withdrawableUnits !== null ? amount(entry, entry.withdrawableUnits) : hasDebt ? t('Checked at Simulate (it depends on your debt)') : t('Unavailable')}</dd></div>)}
      {view.identifiers.map(id => <div key={id.kind}><dt>{t(lendingIdentifierLabel[id.kind])}</dt><dd title={id.value}>{id.kind === 'SHARES' ? id.value : shortAddress(id.value)}</dd></div>)}
      <div><dt>{t('Position read')}</dt><dd>{t('At slot {0}', String(view.slot))}</dd></div>
      <div><dt>{t('Rates read')}</dt><dd>{rates && view.ratesSlot !== null ? t('{0} (slot {1})', rates, String(view.ratesSlot)) : t('Unavailable')}</dd></div>
    </dl>
    {/* BUILD §7: Kamino farm incentives are not read, so the rates above never include them (as the card's market facts say). */}
    {kamino && <p className={styles.note}>{t('Protocol incentives are not included in these figures.')}</p>}
    {!earn && <p className={styles.note}>{t('Risk uses the protocol’s own measures and oracle prices at the read slot, not an Aave health factor. FloFi’s Review refuses a borrow or withdrawal that would leave debt above half of the protocol’s liquidation limit.')}</p>}
    {view.readOnly && <p className={styles.note}>{t(lendingReadOnly[view.readOnly])}</p>}
    {view.manageable && prepare && <LendingPositionActions view={view} prepare={prepare}/>}
    <ProtocolLinkText link={lendingPositionLink(view)}/>
  </div>;
}
/**
 * The capability-driven actions of a manageable lending position. Each one authors exactly one step bound to this position (its protocol, the chosen
 * market of this position, the explicit position) and opens it on the Canvas; Repay all proposes the ceiling the scan computed (the most the owner
 * authorizes), Withdraw all what the position holds now. Nothing is simulated, signed or sent here.
 */
function LendingPositionActions({ view, prepare }: { view: LendingPositionView; prepare: PrepareLendingPosition }) {
  const { t } = useLocale();
  const [open, setOpen] = useState<LendingPositionAction | null>(null), [market, setMarket] = useState(''), [typed, setTyped] = useState('');
  const [error, setError] = useState<'AMOUNT' | 'FAILED' | null>(null), [refusal, setRefusal] = useState<{ readonly code: string; readonly choice: SolanaLendingInput } | null>(null);
  const formId = useId(), form = useRef<HTMLFormElement>(null);
  // An opened action form takes the focus (its first field, else its submit button), so keyboard and screen-reader users land in it.
  useEffect(() => { if (open) form.current?.querySelector<HTMLElement>('select, input, button')?.focus(); }, [open]);
  const actions = lendingPositionActions(view);
  if (!actions.length) return null;
  const targets = open ? lendingPositionTargets(view).filter(target => target.action === open) : [];
  const target = targets.find(entry => entry.marketId === market) ?? targets[0];
  const choose = (action: LendingPositionAction) => { setOpen(current => current === action ? null : action); setMarket(''); setTyped(''); setError(null); setRefusal(null); };
  const run = (choice: SolanaLendingInput, fresh = false) => {
    const code = prepare(choice, fresh);
    setRefusal(code ? { code, choice } : null);
  };
  const submit = () => {
    if (!target) return;
    let choice: SolanaLendingInput;
    try { choice = lendingPositionChoice(view, target, typed); }
    catch (cause) { setError(cause instanceof Error && /AMOUNT/.test(cause.message) ? 'AMOUNT' : 'FAILED'); return; }
    setError(null); run(choice);
  };
  return <>
    <div className={styles.actions} role="group" aria-label={t('Position actions')}>
      {actions.map(action => <button key={action} type="button" className="ux-button ux-button-small" aria-expanded={open === action}
        aria-controls={open === action && target ? formId : undefined} onClick={() => choose(action)}>{t(lendingActionLabel[action])}</button>)}
    </div>
    {open && target && <LendingActionForm ref={form} id={formId} action={open} targets={targets} target={target} typed={typed} error={error}
      onMarket={value => { setMarket(value); setError(null); }} onTyped={value => { setTyped(value); setError(null); }} onSubmit={submit}/>}
    {error === 'FAILED' && <p role="alert">{t('This position could not be prepared. Nothing was simulated or sent. Refresh the positions and try again.')}</p>}
    <p className={styles.note}>{t('These actions prepare the workflow only. You review it and confirm in your wallet; nothing is executed here.')}</p>
    {refusal && <PreparationRefusal code={refusal.code} startNew={() => run(refusal.choice, true)}/>}
  </>;
}

/**
 * The exact amount a FULL action authors (Repay all: the ceiling the owner authorizes; Withdraw all: what the position holds), in the reader's separators
 * with every recorded digit ("2.125" reads "2,125" in Portuguese, never "2.125"): never rounded, since it is the amount the owner authorizes.
 */
export function lendingTargetAmountText(target: Pick<LendingPositionTarget, 'amount'>, language: 'EN' | 'PT'): string {
  return target.amount === null ? '—' : displayTokenAmount(target.amount, { language })?.exactText ?? '—';
}
/**
 * One open position action: its market (a choice when several), what the position owes or holds there now, the amount (typed; or for Repay all /
 * Withdraw all the exact amount it authors) and Prepare. An invalid amount marks its field and is described by the message beside it.
 */
export function LendingActionForm({ ref, id, action, targets, target, typed, error, onMarket, onTyped, onSubmit }: { ref?: Ref<HTMLFormElement> | undefined; id: string;
  action: LendingPositionAction; targets: readonly LendingPositionTarget[]; target: LendingPositionTarget; typed: string; error: 'AMOUNT' | 'FAILED' | null;
  onMarket(market: string): void; onTyped(amount: string): void; onSubmit(): void }) {
  const { t, language, amount } = useLendingFormat();
  const errorId = `${id}-error`, invalid = error === 'AMOUNT';
  const exact = lendingTargetAmountText(target, language === 'PT' ? 'PT' : 'EN');
  return <form ref={ref} id={id} className={styles.actions} aria-label={t(lendingActionLabel[action])} onSubmit={event => { event.preventDefault(); onSubmit(); }}>
    {targets.length > 1 ? <label>{t('Market')}
      <select value={target.marketId} onChange={event => onMarket(event.target.value)}>
        {targets.map(entry => <option key={entry.marketId} value={entry.marketId}>{entry.label}</option>)}
      </select>
    </label> : <span>{target.label}</span>}
    {target.current !== null && <small>{t(target.operation === 'repay' || target.operation === 'borrow' ? 'Owed now' : 'Held now')} · {amount(target, target.current)}</small>}
    {target.mode === 'EXACT' ? <label>{t('Amount ({0})', target.symbol)}
      <input inputMode="decimal" autoComplete="off" value={typed} onChange={event => onTyped(event.target.value)}
        {...invalid ? { 'aria-invalid': true, 'aria-describedby': errorId } : {}}/>
    </label> : <small>{t(action === 'REPAY_ALL' ? 'Repays the whole debt. Spends at most {0} {1}, the maximum you authorize; the protocol takes only what is owed when it lands.'
      : 'Withdraws everything this position holds: about {0} {1} expected.', exact, target.symbol)}</small>}
    <button type="submit" className="ux-button ux-button-small">{t('Prepare in the Editor')}</button>
    {invalid && <p id={errorId} role="alert">{t('Enter a valid amount greater than 0.')}</p>}
  </form>;
}

/** What an owner can choose for a position lives with the other position rules; a Guardian's preparation on the server uses the same. */
export { liquidityPositionActions, liquidityPositionChoiceFor, liquidityPositionPoolOf, type LiquidityPositionAction } from '../../domain/liquidity-position-choice';
const SHARES = [2_500, 5_000, 7_500] as const;
const rangeLabel = { IN_RANGE: 'In range', BELOW_RANGE: 'Out of range (below)', ABOVE_RANGE: 'Out of range (above)' } as const;
const unmanageable: Readonly<Record<string, string>> = {
  POOL_NOT_VERIFIED: 'FloFi cannot verify this pool, so it cannot prepare actions for this position.',
  LEGACY_POSITION_TOKEN: 'This position token type is not managed by FloFi.',
  DELEGATED_POSITION_TOKEN: 'This position token is delegated, so FloFi does not manage it.',
  READ_ONLY_PROTOCOL: 'FloFi reads this protocol but prepares no action for it.',
  POSITION_TOO_LONG: 'This position covers more prices than FloFi manages in one transaction. You can manage it on Meteora.',
  DELEGATED_POSITION: 'Another address operates this position or receives its fees, so FloFi does not manage it.',
  POSITION_LOCKED: 'The liquidity of this position is locked for now, so FloFi prepares no action for it.',
  REWARDS_UNSUPPORTED: 'This pool emits rewards FloFi does not model yet, so it cannot prepare actions for this position.',
};

/**
 * A verified liquidity position's facts (range and state, current price, liquidity status, principal, recorded owed tokens and fees, what a
 * collection would pay now, last verification) and its capability-driven actions. The actions PREPARE the workflow and open the Editor; they
 * never simulate, sign or send anything.
 */
function LiquidityPositionFacts({ view, assets = [], rewards, locked = false, now = Date.now(), prepare }: { view: LiquidityPositionView; assets?: readonly PositionAsset[]; rewards?: PositionRewards | undefined; locked?: boolean; now?: number;
  prepare: PreparePosition | null }) {
  const { t, language } = useLocale();
  const lang = language === 'PT' ? 'PT' : 'EN';
  const [removing, setRemoving] = useState(false), [share, setShare] = useState(5_000);
  const [refusal, setRefusal] = useState<{ readonly code: string; readonly choice: LiquidityPositionChoice | null } | null>(null);
  // Six significant digits rounded down (what the owner holds is never overstated), the exact amounts one tap away (TokenAmountText).
  const exact = (units: string, token: { decimals: number }) => displayTokenAmount({ units, decimals: token.decimals })?.exact ?? null;
  const pair = (units: readonly (string | null)[]) => {
    const parts = units[0] !== null && units[1] !== null ? [exact(units[0]!, view.token0), exact(units[1]!, view.token1)] : [null, null];
    return parts[0] !== null && parts[1] !== null
      ? <TokenAmountText value={`${parts[0]} ${view.token0.symbol} + ${parts[1]} ${view.token1.symbol}`} rounding="down"/> : null;
  };
  // The price unit is the catalog's own phrase ("WETH per USDC" / "WETH por USDC"), never an English word inside a Portuguese line.
  const priced = (value: string) => t('{0} {1} per {2}', value, view.price.quote, view.price.base);
  // P03 (BUILD-FLOFI-PRODUCT-FIX-002): short prices (six significant figures; the exact bounds in the title), a whole-range position named as such.
  const range = rangeDisplay(view, lang);
  const valuation = positionValuation(assets, now);
  const verified = formatObservedAt(view.observedAt, language);
  const actions = prepare ? liquidityPositionActions(view) : [];
  const orca = isSolanaPositionProtocol(view.ref.protocol);
  // P04 (BUILD-FLOFI-PRODUCT-FIX-002): a click never does nothing silently: an action the view cannot form, or a preparation the Editor refused, says why.
  const run = (choice: LiquidityPositionChoice | null, fresh = false) => {
    if (!prepare) return;
    if (!choice) { setRefusal({ code: 'LIQUIDITY_POSITION_CHOICE_INVALID', choice: null }); return; }
    let code: string | null;
    try { code = prepare(choice, liquidityPositionPoolOf(view), fresh); } catch { code = 'LIQUIDITY_POSITION_PREPARATION_FAILED'; }
    setRefusal(code ? { code, choice } : null);
  };
  return <div className={styles.liquidity} data-liquidity-position={view.ref.positionId}>
    <dl className={styles.facts}>
      <div><dt>{t('Estimated value')}</dt><dd data-position-valuation={valuation.kind}>{valuation.kind === 'COMPLETE' ? `≈ ${formatUsdValue(valuation.usd, language)}`
        : valuation.kind === 'PARTIAL' ? t('≈ {0} (partial: {1} not priced)', formatUsdValue(valuation.usd, language), valuation.unpriced.join(', ')) : t('Valuation unavailable')}</dd></div>
      <div><dt>{t('Range')}</dt><dd title={range.full ? undefined : range.exact}>{range.full ? t('Full range (0 to ∞)') : priced(`${range.lower} – ${range.upper}`)} · {t(view.rangeState ? rangeLabel[view.rangeState] : 'Range state unavailable')}</dd></div>
      <div><dt>{t('Current price')}</dt><dd title={view.currentPrice ?? undefined}>{view.currentPrice === null ? t('Unavailable') : priced(compactDecimal(view.currentPrice, lang))}</dd></div>
      {/* The position's status (an adjective, "Aberta"), never the catalog's verb "Open" → "Abrir" of the buttons. */}
      <div><dt>{t('Liquidity')}</dt><dd>{t(locked ? 'Locked for good' : view.status === 'OPEN' ? 'Open (has liquidity)' : 'Empty (no liquidity)')}</dd></div>
      <div><dt>{t('Principal')}</dt><dd>{pair(view.principal) ?? t('Unavailable')}</dd></div>
      <div><dt title={t('Fees and tokens the protocol has already checkpointed for this position. They are part of what a collection pays.')}>{t('Owed tokens and fees (recorded)')}</dt>
        <dd>{pair(view.recordedOwed) ?? t('Unavailable')}</dd></div>
      <div><dt title={t('Exactly what collecting would pay now: the recorded amounts plus the fees earned since. Your liquidity is not included.')}>{t('Collectable now')}</dt>
        <dd>{view.collectable ? pair(view.collectable) : t('Unavailable')}</dd></div>
      <RewardFacts rewards={rewards}/>
      {verified && <div><dt>{t('Last verified')}</dt><dd>{verified}</dd></div>}
    </dl>
    {!view.manageable.ok && !locked && <p className={styles.note}>{t(unmanageable[view.manageable.reason] ?? 'FloFi cannot prepare actions for this position.')}</p>}
    {actions.length > 0 && <>
      <div className={styles.actions} role="group" aria-label={t('Position actions')}>
        {actions.includes('COLLECT') && <button type="button" className="ux-button ux-button-small" onClick={() => run(liquidityPositionChoiceFor(view, 'COLLECT'))}>{t('Collect fees')}</button>}
        {actions.includes('REMOVE') && <button type="button" className="ux-button ux-button-small" aria-expanded={removing} onClick={() => setRemoving(value => !value)}>{t('Remove liquidity')}</button>}
        {actions.includes('CLOSE') && <button type="button" className="ux-button ux-button-small" onClick={() => run(liquidityPositionChoiceFor(view, 'CLOSE'))}>{t('Close position')}</button>}
      </div>
      {!actions.includes('COLLECT') && view.collectable && <p className={styles.note}>{t('Nothing to collect right now.')}</p>}
      {removing && <div className={styles.actions} role="group" aria-label={t('Share of liquidity to remove')}>
        <label>{t('Share to remove')}
          <select value={share} onChange={event => setShare(Number(event.target.value))}>
            {SHARES.map(value => <option key={value} value={value}>{value / 100}%</option>)}
            {!orca && actions.includes('CLOSE') && <option value={10_000}>{t('100% (keep the position NFT)')}</option>}
          </select>
        </label>
        <button type="button" className="ux-button ux-button-small" onClick={() => run(liquidityPositionChoiceFor(view, 'REMOVE', share))}>{t('Prepare removal')}</button>
      </div>}
      <p className={styles.note}>{t(orca && actions.includes('CLOSE') ? view.ref.protocol === 'METEORA' ? 'These actions prepare the workflow only. You review it and confirm in your wallet; nothing is executed here. Closing a Meteora position refunds its account rent.'
        : 'These actions prepare the workflow only. You review it and confirm in your wallet; nothing is executed here. Closing an Orca position refunds its account rent.'
        : 'These actions prepare the workflow only. You review it and confirm in your wallet; nothing is executed here.')}</p>
    </>}
    {refusal && <PreparationRefusal code={refusal.code} startNew={() => run(refusal.choice, true)}/>}
    <ProtocolLinkText link={liquidityPositionLink(view)}/>
  </div>;
}

/**
 * Why the Editor did not take a position action (nothing was prepared, simulated or sent): the open workflow has other steps (the owner may start a
 * new workflow for the position — an explicit click), it is still being executed or checked (it is never changed under its run), or the
 * preparation failed.
 */
/** P04 (BUILD-FLOFI-PRODUCT-FIX-002): the known reasons a position action could not be prepared, each with what the owner can do. */
const PREPARATION_REASONS: Readonly<Record<string, string>> = {
  LIQUIDITY_POSITION_UNAVAILABLE: 'Position actions are not available on this page right now. Open the position in chat or in the Editor; nothing was sent.',
  LENDING_POSITION_UNAVAILABLE: 'Position actions are not available on this page right now. Open the position in chat or in the Editor; nothing was sent.',
  LIQUIDITY_POSITION_CHOICE_INVALID: 'This action is not available for this position as it was last read. Refresh the positions and try again; nothing was sent.',
  UNISWAP_POSITION_POOL_MISMATCH: 'This position’s pool no longer matches FloFi’s verified pool. Refresh the positions; nothing was sent.',
  ORCA_POSITION_POOL_MISMATCH: 'This position’s pool no longer matches FloFi’s verified pool. Refresh the positions; nothing was sent.',
  METEORA_PRICE_RANGE_TOO_WIDE: 'This position covers more prices than FloFi manages in one transaction. You can manage it on Meteora.',
  UNISWAP_POSITION_NETWORK_UNSUPPORTED: 'FloFi cannot prepare actions for Uniswap positions on this network yet. You can manage it on Uniswap; nothing was sent.',
};
export function PreparationRefusal({ code, startNew }: { code: string; startNew: () => void }) {
  const { t } = useLocale();
  if (code === 'POSITION_WORKFLOW_HAS_OTHER_STEPS') return <div role="alert" className={styles.actions} data-position-refusal={code}>
    <p>{t('Your current workflow has other steps. Start a new workflow for this position; the current one stays in your history if you saved it.')}</p>
    <button type="button" className="ux-button ux-button-small" onClick={startNew}>{t('Start a new workflow')}</button>
  </div>;
  return <p role="alert" data-position-refusal={code}>{t(code === 'POSITION_WORKFLOW_EXECUTING'
    ? 'Your current workflow is still being executed or checked. Follow it in Operate; prepare this position once it has finished. Nothing was changed.'
    : PREPARATION_REASONS[code] ?? 'This position could not be prepared. Nothing was simulated or sent. Refresh the positions and try again.')}</p>;
}
