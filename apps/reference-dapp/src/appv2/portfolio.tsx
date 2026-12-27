// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { COINGECKO_API_URL } from '../domain/market-overview';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { keepPage, PAGE_KEPT_MS, recallPage } from '../state/page-memory';
import { loadPortfolioSnapshot } from '../state/portfolio-snapshot';
import { earlyOr, readEarly } from '../state/early-reads';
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
import { bitcoinToRead, portfolioRequest } from '../domain/portfolio-request';
import type { SnapshotPriceSource, SnapshotRow } from '../domain/portfolio-snapshot';
import { networkName, snapshotGroups, UNPRICED_TEXT } from '../domain/portfolio-snapshot-text';
import { balanceSources } from '../domain/spendable-balance';
import { formatScaled } from '../automations/decimal';
import { positionsWalletKey, type DefiPosition, type PositionScan, type PositionWallet } from '../domain/defi-positions';
import { lendingPositionKey } from '../domain/solana-lending-positions';
import { positionValuation } from '../domain/liquidity-position-display';
import { networkIdentity } from '../domain/network-registry';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { Allocation, BitcoinFacts, Headline, leadingOf, PartCard, Parts, PositionFacts, type Leading, type PortfolioOverview } from './portfolio-overview';
import { useSlow, Waiting, WaitingLine } from './waiting';
import { guardianMetricText, guardianValueText, type GuardianMetric } from '../automations/guardian';
import { guardedPosition } from '../domain/guardian-view';
import { useGuardians, type Guardians } from '../state/guardians';
import { watchOptionsOf } from './guardian-draft';
import type { GuardianOpener } from './guardian-prepare';
import { useNowTime, usePositionGuardians } from './guardians';
import styles from './page.module.css';
import own from './portfolio.module.css';

/**
 * APPV2 — Portfolio ("/app/dashboard · Portfólio" board).
 *
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the totals, the allocation, every wallet of the person and what is missing are the canonical snapshot's
 * (`usePortfolioSnapshot`; the one the chat shows), drawn by `portfolio-overview.tsx`. It reads more than the balances and takes longer, so until it answers
 * (and when it cannot) the page shows the connected wallets' balances the sidebar already has (`useSharedPortfolio`), and says that they are only those.
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P11): each card also says which Guardian watches exactly its position, in exactly the wallet on screen, and starts one from it (`guardians.tsx`).
 * The position cards and their actions stay on the wallet's own scan (`/api/dashboard/positions`). Nothing is priced, converted or estimated here: a value is
 * the one a read returned, and a total is an exact sum, said to be partial beside the figure whenever a part of it is missing. A position's own controls are
 * the existing ones, shown in place when the card is opened; they only prepare a step in the Editor, as before.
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

/** The positions the DeFi section last showed for its wallet, and the snapshot (`page-memory.ts`), drawn on the next visit while they are read again. */
type KeptPositions = { readonly wallets: readonly PositionWallet[]; readonly wallet: string; readonly scans: readonly PositionScan[] };
type KeptPage = { readonly positions?: KeptPositions & { readonly at: number }; readonly snapshot?: PortfolioOverview & { readonly at: number } };
/** Both parts share one place, so a settled operation, another account and a sign-out drop both; keeping one never makes the other look newer than it is. */
const keepPart = (identity: string | null, part: KeptPage) => keepPage<KeptPage>('positions', identity, { ...recallPage<KeptPage>('positions', identity), ...part });
function recallPart<K extends keyof KeptPage>(identity: string | null, part: K): KeptPage[K] | null {
  const kept = recallPage<KeptPage>('positions', identity)?.[part];
  return kept && Date.now() - kept.at <= PAGE_KEPT_MS ? kept : null;
}
const portfolioIdentity = (conversationScope: string | null | undefined, user: string | null, evm: string | null, solana: string | null) =>
  evm || solana ? JSON.stringify([conversationScope, user, evm?.toLowerCase(), solana]) : null;
const historyWait = (evm: string | null, solana: string | null) => JSON.stringify([evm?.toLowerCase() ?? null, solana]);
/** The history answered before the page was opened (`readHistoryEarly`): as after a visit, the balances already known do not wait for it (`historyPending`). */
export const historyAnswered = (evm: string | null, solana: string | null) => keepPage('history-wait', historyWait(evm, solana), true);
/** Visits of this page in this tab: a question asked before Privy says who is here is this visit's alone. */
let visits = 0;
type Scans = { readonly wallets: readonly PositionWallet[] | null; readonly selected: PositionWallet | null; readonly scans: readonly PositionScan[] | null; readonly loading: boolean };
/**
 * Whose figures this page may draw, and when they are asked for again: `scope` changes (what was drawn is dropped) with the wallets, the session, a wallet proof and an
 * operation that settled; `key` also with Refresh, which keeps what is shown until the new answer. Both count from this visit on, so neither can say whether a read an
 * earlier visit left under way is still the answer: `asking` does, for the person seen here (`loadPortfolioSnapshot` adds the moment it is asked).
 */
function useReadScope(evm: string | null, solana: string | null) {
  const [version, setVersion] = useState({ proof: 0, refresh: 0 }), [visit] = useState(() => ++visits);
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
  const identity = user !== undefined ? portfolioIdentity(conversationScope, user, evm, solana) : null;
  const asking = () => JSON.stringify([conversationScope, user === undefined ? visit : { user }, changes]);
  // A read started before the page was opened is this visit's first read and no other: never a refresh's, nor one after a proof, a settled operation or another account.
  const early = version.proof === 0 && version.refresh === 0 && changes === 0 ? identity : null;
  return { scope, key, identity, early, asking, privy, known: user !== undefined, refresh: () => setVersion(value => ({ ...value, refresh: value.refresh + 1 })) };
}
/** The wallet whose positions come first: a connected one, or the only one there is. */
const defaultWallet = (wallets: readonly PositionWallet[], evm: string | null, solana: string | null): PositionWallet | null =>
  wallets.find(wallet => wallet.address === evm?.toLowerCase() || wallet.address === solana) ?? (wallets.length === 1 ? wallets[0]! : null);
/** The wallets FloFi can scan and the scans of one of them: the existing reads, re-asked when a wallet proof changes or on Refresh. */
export function usePositions(evm: string | null, solana: string | null, chosen: string | null) {
  const { scope, key, identity, early, refresh } = useReadScope(evm, solana);
  const [kept] = useState(() => recallPart(identity, 'positions'));
  const [directory, setDirectory] = useState<{ readonly key: string; readonly scope: string; readonly wallets: readonly PositionWallet[] | null } | null>(kept && scope ? { key: '', scope, wallets: kept.wallets } : null);
  useEffect(() => {
    if (!scope || !key) return;
    const controller = new AbortController();
    void earlyOr(early && `wallets:${early}`, () => readPositions<readonly PositionWallet[]>(controller.signal)).then(
      wallets => { if (!controller.signal.aborted) setDirectory({ key, scope, wallets }); },
      () => { if (!controller.signal.aborted) setDirectory({ key, scope, wallets: null }); });
    return () => controller.abort();
  }, [key]);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P09): Refresh reads the wallets again behind the ones shown, so the selector and the button do not leave under the
  // pointer. Another wallet, session or proof still discards them at once.
  const wallets = directory?.key === key ? directory.wallets : scope !== null && directory?.scope === scope ? directory.wallets ?? undefined : undefined;
  const selected = wallets?.find(wallet => positionsWalletKey(wallet) === chosen) ?? (wallets ? defaultWallet(wallets, evm, solana) : null);
  const scanKey = selected ? `${key}|${positionsWalletKey(selected)}` : null;
  const [scanned, setScanned] = useState<{ readonly key: string; readonly scope: string; readonly wallet: string; readonly scans: readonly PositionScan[] | null } | null>(kept && scope ? { key: '', scope, ...kept } : null);
  useEffect(() => {
    if (!selected || !scanKey || !scope) return;
    const controller = new AbortController(), wallet = positionsWalletKey(selected);
    void earlyOr(early && `scan:${early}:${wallet}`, () => readPositions<readonly PositionScan[]>(controller.signal, selected)).then(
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
    if (current?.scans && wallets && selected) keepPart(identity, { positions: { wallets, wallet: positionsWalletKey(selected), scans: current.scans, at: Date.now() } });
  }, [identity, current]);
  const state: Scans = { wallets: wallets ?? null, selected, scans: current ? current.scans : behind, loading: wallets === undefined || Boolean(selected && !current) };
  return { ...state, unavailable: wallets === null || Boolean(current && current.scans === null), refresh };
}

/** The whole snapshot costs more than the balances: while the page stays open it is read again this often, not at every refresh of the sidebar's card. */
const SNAPSHOT_AGAIN_MS = 5 * 60_000, BITCOIN_WAIT_MS = 3_000;
/**
 * The account's Bitcoin wallet, as FloFi's server lists the ones this account proved: the browser names no other. It is waited for briefly, so a slow list delays the
 * snapshot by that much at most: the figures are then partial, and say so.
 */
async function bitcoinWallet(privy: ReturnType<typeof useFloFiPrivy>): Promise<{ readonly address: string | null; readonly more: readonly string[]; readonly session: string | null; readonly others: number; readonly unknown: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unknown = { address: null, more: [], session: null, others: 0, unknown: true };
  try {
    return await Promise.race([(async () => {
      if (privy && !privy.ready) return unknown;
      const session = privy?.authenticated ? await privy.getAccessToken().catch(() => null) : null;
      const list = await (await import('../app/account-action')).bitcoinWalletList(session);
      return list.ok ? { ...bitcoinToRead(list.value), session, unknown: false } : unknown;
    })(), new Promise<typeof unknown>(resolve => { timer = setTimeout(() => resolve(unknown), BITCOIN_WAIT_MS); })]);
  } catch { return unknown; } finally { clearTimeout(timer); }
}
type Reading = { readonly evm: string | null; readonly solana: string | null; readonly bitcoin: boolean; readonly privy: ReturnType<typeof useFloFiPrivy>; readonly asking: string;
  /** Whether anybody still waits for the answer. */ readonly wanted?: () => boolean; readonly idle?: boolean };
/** The account's Bitcoin wallet, then the snapshot. It fails with a closed code, and no failure is an empty portfolio. */
async function readOverview({ evm, solana, bitcoin, privy, asking, wanted = () => true, idle = false }: Reading): Promise<PortfolioOverview> {
  const wallet = bitcoin ? await bitcoinWallet(privy) : null;
  if (!wanted()) throw new Error('PORTFOLIO_NOT_WANTED');
  const result = await loadPortfolioSnapshot(asking, { ...portfolioRequest({ evm, solana }, wallet), ...idle ? { idle } : {} });
  if (!result.ok) throw new Error(result.code);
  return { snapshot: result.snapshot, left: { omittedWallets: result.omittedWallets, bitcoinUnproven: result.bitcoin === 'NOT_PROVEN', bitcoinUnknown: Boolean(wallet?.unknown), otherBitcoin: wallet?.others ?? 0 } };
}
/**
 * The page's own reads, started before it is opened (`early-reads.ts`): its first reads, and what it draws if it is opened later. `idle`: nobody asked for the page yet;
 * the server answers that only where the market budget is not shared by everybody's reads (`portfolio-web.ts`).
 */
export function readPortfolioEarly({ conversationScope, ...reading }: Omit<Reading, 'asking' | 'wanted'> & { readonly conversationScope: string | null }): void {
  const { evm, solana, privy } = reading, user = privy && !privy.ready ? undefined : privy?.userId ?? null;
  const identity = user === undefined ? null : portfolioIdentity(conversationScope, user, evm, solana);
  if (identity === null || user === undefined) return;
  // Once the page is open it reads its own positions: they are not asked for a second time here.
  const signal = new AbortController().signal, seen = visits, opened = () => visits !== seen;
  const snapshot = readEarly(`portfolio:${identity}`, () => readOverview({ ...reading, asking: JSON.stringify([conversationScope, { user }, 0]) }))
    .then(value => { if (value) keepPart(identity, { snapshot: { ...value, at: Date.now() } }); return value !== null; });
  const positions = () => readEarly(`wallets:${identity}`, () => readPositions<readonly PositionWallet[]>(signal)).then(async wallets => {
    const selected = wallets && defaultWallet(wallets, evm, solana);
    if (!wallets || !selected || opened()) return;
    const wallet = positionsWalletKey(selected), scans = await readEarly(`scan:${identity}:${wallet}`, () => readPositions<readonly PositionScan[]>(signal, selected));
    if (scans) keepPart(identity, { positions: { wallets, wallet, scans, at: Date.now() } });
  });
  // The snapshot scans the same positions and the server holds them for half a minute, so for a page nobody opened they are asked after it, and only when it was answered.
  if (reading.idle) void snapshot.then(answered => answered && !opened() ? positions() : undefined); else void positions();
}
/**
 * The person's whole portfolio: the connected wallets and every other wallet of the session, as `/api/dashboard/snapshot` reads them. Kept, dropped and read again by the
 * same rules as the positions. `bitcoin`: the account can hold Bitcoin wallets here.
 */
export function usePortfolioSnapshot(evm: string | null, solana: string | null, bitcoin: boolean) {
  const { scope, key, identity, early, asking, privy, known, refresh } = useReadScope(evm, solana);
  const [kept] = useState(() => recallPart(identity, 'snapshot'));
  // Only the restored session can name the account's own Bitcoin wallet. It is waited for, not for ever: the balances are on screen meanwhile. When it comes back after that, the
  // question was asked without it and is asked once more (`named`), behind the figures already shown.
  const named = !bitcoin || known, [waited, setWaited] = useState(false), ready = named || waited;
  useEffect(() => { if (ready) return; const timer = setTimeout(() => setWaited(true), BITCOIN_WAIT_MS); return () => clearTimeout(timer); }, [ready]);
  const [read, setRead] = useState<{ readonly key: string; readonly scope: string; readonly value: PortfolioOverview | null; readonly failed: boolean } | null>(kept && scope ? { key: '', scope, value: kept, failed: false } : null);
  const asked = useRef(0);
  useEffect(() => {
    if (!scope || !key || !ready) return;
    let current = true;
    asked.current = Date.now();
    // A refresh that failed keeps the last figures of the same person, with their own time, and the page says so.
    const failed = () => setRead(last => ({ key, scope, value: last?.scope === scope ? last.value : null, failed: true }));
    void earlyOr(early && `portfolio:${early}`, () => readOverview({ evm, solana, bitcoin, privy, asking: asking(), wanted: () => current }))
      .then(value => { if (current) setRead({ key, scope, failed: false, value }); }, () => { if (current) failed(); });
    return () => { current = false; };
  // `privy` is read when the question is asked: only who is signed in (`scope`), or knowing it at last (`named`), asks again.
  }, [key, bitcoin, ready, named]);
  useEffect(() => watchPortfolio(done => { if (!done && Date.now() - asked.current >= SNAPSHOT_AGAIN_MS) refresh(); }), []);
  const mine = read && read.scope === scope ? read : null, current = mine?.key === key ? mine : null;
  useEffect(() => { if (current?.value && !current.failed) keepPart(identity, { snapshot: { ...current.value, at: Date.now() } }); }, [identity, current]);
  return { value: mine?.value ?? null, loading: Boolean(scope) && !current, failed: Boolean(current?.failed), refresh };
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

/** BUILD-FLOFI-PRODUCT-FIX-010 (P05): what the scan drawn on this page did not read whole, by name ("Aave V3 · Base"). */
export const unreadScans = (scans: readonly PositionScan[] | null): readonly string[] =>
  (scans ?? []).filter(scan => scan.status !== 'COMPLETE' && scan.status !== 'UNSUPPORTED').map(scan => `${scan.protocol} · ${networkIdentity(scan.chain)?.name ?? scan.network}`);
/**
 * The total and the positions under it are two reads, made at different times: one said "Complete" above another that said some scans could not be completed. The page gives one answer, the
 * more careful one, with its reason. A figure that is already partial, or not there yet, keeps its own words.
 */
export const withScanGaps = (leading: Leading, unread: readonly string[], tr: ReturnType<typeof useLocale>['t']): Leading =>
  leading.state !== 'complete' || !unread.length ? leading : { ...leading, state: 'partial', notes: [tr('Could not be read now: {0}.', unread.join(', '))] };

/**
 * One card: a plain position, or a lending position's rows together (as the existing list groups them). An Aave account on a network is one position: every deposit of it backs every debt, it has
 * one health factor and one Guardian watches it, so its rows are one card.
 */
type Group = { readonly key: string; readonly scan: PositionScan; readonly rows: readonly DefiPosition[] };
export function groupsOf(scans: readonly PositionScan[]): Group[] {
  const groups: Group[] = [];
  for (const scan of scans) {
    const lending = new Map<string, DefiPosition[]>();
    for (const position of scan.positions) {
      if (!position.lending && position.type === 'LIQUIDITY') { groups.push({ key: `${scan.chain}:${scan.protocol}:${position.id}`, scan, rows: [position] }); continue; }
      const key = position.lending ? lendingPositionKey(position.lending.ref) : '', rows = lending.get(key);
      if (rows) { rows.push(position); continue; }
      const created = [position];
      lending.set(key, created); groups.push({ key: `${scan.chain}:${scan.protocol}${key && `:${key}`}`, scan, rows: created });
    }
  }
  return groups;
}
/** The assets a position holds (never what it owes) that have an amount, with the fresh value each one's read returned (null: none). */
function heldValues(rows: readonly DefiPosition[], now: number): (string | null)[] {
  return rows.filter(row => row.type !== 'VARIABLE_DEBT').flatMap(row => row.assets.filter(asset => asset.units !== null && asset.units !== '0')
    .map(asset => asset.valuation && Date.parse(asset.valuation.expiresAt) > now ? asset.valuation.usd : null));
}
/**
 * What the snapshot counts for a card's assets, when every one of them has a value there. A scan prices with the verified feed alone, so a card it could not value would
 * otherwise say "unavailable" beside a total that holds it.
 */
export function countedValue(group: Pick<Group, 'scan' | 'rows'>, overview: PortfolioOverview | null, owner: PositionWallet | null): string | null {
  const index = overview && owner ? overview.snapshot.wallets.findIndex(wallet => wallet.namespace === owner.namespace && (owner.namespace === 'eip155' ? wallet.address.toLowerCase() === owner.address.toLowerCase() : wallet.address === owner.address)) : -1;
  if (!overview || index < 0) return null;
  const { chain, protocol } = group.scan, first = group.rows[0]!, id = first.lending ? lendingPositionKey(first.lending.ref) : first.type === 'LIQUIDITY' ? `${chain}:${protocol}:${first.id}` : `${chain}:${protocol}`;
  const assets = new Set(group.rows.filter(row => row.type !== 'VARIABLE_DEBT').flatMap(row => row.assets.map(asset => asset.address.toLowerCase())));
  const rows = overview.snapshot.rows.filter(row => row.wallet === index && row.positionId === id && (row.kind === 'SUPPLIED' || row.kind === 'LIQUIDITY') && assets.has((row.asset.address ?? '').toLowerCase()));
  return rows.length > 0 && rows.every(row => row.valueUsd !== null) ? sumUsd(rows.map(row => row.valueUsd)) : null;
}
const RANGE = { IN_RANGE: ['success', 'In range'], BELOW_RANGE: ['attention', 'Out of range (below)'], ABOVE_RANGE: ['attention', 'Out of range (above)'] } as const;

/** The rate of a deposit that is alone, or the figure the protocol itself says its loan by: a health factor on Aave, a loan-to-value on the others. Null: the scan does not state one. */
export function positionFigure({ scan, rows }: Pick<Group, 'scan' | 'rows'>, language: Language): string | null {
  const said = (metric: GuardianMetric, value: string) => { const name = guardianMetricText(metric, language); return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${guardianValueText(metric, value, null, language)}`; };
  const risk = rows[0]?.lending?.risk, ratio = risk?.model === 'KAMINO_LTV' ? risk.ltvBps : risk?.model === 'JUPITER_VAULT_RATIO' ? risk.debtRatioBps : null, owes = rows.some(row => row.type === 'VARIABLE_DEBT');
  if (rows[0]?.type === 'LIQUIDITY') return null;
  if (!rows[0]?.lending && scan.risk && /^[0-9]{1,78}$/.test(scan.risk.healthFactor)) return said('HEALTH_FACTOR', formatScaled(BigInt(scan.risk.healthFactor) / 10n ** 14n, 4));
  if (owes) return ratio === null ? null : said('LTV', formatScaled(BigInt(ratio), 2));
  return rows.length === 1 && rows[0]?.apyPercent ? said('SUPPLY_APY', rows[0].apyPercent) : null;
}
type Watching = { readonly guardians: Guardians; readonly opener: GuardianOpener; readonly owner: PositionWallet; readonly now: number };
function PositionCard({ group, now, language, wallet, counted, watching }: { group: Group; now: number; language: Language; wallet: Wallets; counted: string | null; watching: Watching }) {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const position = useMemo(() => guardedPosition(watching.owner, group.scan, group.rows[0]!), [group, watching.owner]), options = useMemo(() => watchOptionsOf(watching.owner, group.scan, group.rows), [group, watching.owner]);
  const guard = usePositionGuardians({ guardians: watching.guardians, opener: watching.opener, position, options, figure: positionFigure(group, language), now: watching.now });
  const first = group.rows[0]!, liquidity = first.liquidity, lending = first.lending;
  const symbols = liquidity ? `${liquidity.token0.symbol}/${liquidity.token1.symbol}` : [...new Set(group.rows.flatMap(row => row.assets.map(asset => asset.symbol)))].join(' · ');
  const title = lending ? lending.label : `${group.scan.protocol} · ${symbols}`;
  const debt = group.rows.some(row => row.type === 'VARIABLE_DEBT' && row.assets.some(asset => asset.units !== '0'));
  const [tone, state] = first.locked ? [undefined, 'Locked for good'] as const : liquidity ? liquidity.status === 'EMPTY' ? [undefined, 'No liquidity'] as const : liquidity.rangeState ? RANGE[liquidity.rangeState] : [undefined, 'Liquidity position'] as const
    : !lending && group.rows.every(row => row.type === 'VARIABLE_DEBT') ? ['attention', 'Variable debt'] as const : debt ? ['attention', 'Supplied and borrowed'] as const : ['info', 'Deposited'] as const;
  // P03 (BUILD-FLOFI-PRODUCT-FIX-002): a position with some assets priced shows the priced part marked partial (never as the total), not "unavailable".
  const values = heldValues(group.rows, now);
  const valuation = positionValuation(group.rows.filter(row => row.type !== 'VARIABLE_DEBT').flatMap(row => row.assets), now);
  return <li className={styles.position} data-open={open || guard.open || undefined}>
    <div className={styles.positionHead}><strong>{title}</strong><span className={styles.pill} data-tone={tone}>{tr(state)}</span></div>
    <span className={styles.monoLine}>{values.length === 0 ? group.scan.network : <>{valuation.kind === 'COMPLETE' ? formatUsd(valuation.usd, language) : counted !== null ? formatUsd(counted, language)
      : valuation.kind === 'PARTIAL' ? tr('≈ {0} (partial)', formatUsd(valuation.usd, language)) : tr('Valuation unavailable')} · {group.scan.network}</>}</span>
    {guard.line}
    <div className={own.links}><button type="button" className={styles.link} aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>{tr(open ? 'Hide details' : 'Details and actions')}</button>{guard.action}</div>
    {guard.panel}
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

/** One line of the assets table: a balance of the snapshot, or of the connected wallets' read until there is one. */
type AssetLine = { readonly key: string; readonly symbol: string; readonly name: string | null; readonly network: string; readonly address: string | null; readonly amount: string | null; /** What can be used of it, when open work or its issuer holds a part back. */ readonly available?: string; readonly code: string | null;
  readonly valueUsd: string | null; readonly why: string | null; readonly price: { readonly source: SnapshotPriceSource; readonly observedAt: string } | null };
const snapshotLines = ({ snapshot }: PortfolioOverview, language: Language): AssetLine[] => { const sources = balanceSources(snapshot); return snapshotGroups(snapshot).assets.map((row: SnapshotRow, i, all) => {
  const units = row.displayUnits === undefined ? row.units : row.displayUnits, source = sources.find(item => item.wallet === row.wallet && item.asset.key === row.asset.key && item.units?.toString() === row.units);
  // Two tokens of one network can share a symbol: the one outside FloFi's list then says which contract it is.
  const twin = !row.catalog && row.asset.address !== null && all.some(({ network, asset }) => network === row.network && asset.symbol === row.asset.symbol && asset.key !== row.asset.key);
  return { key: `${row.wallet}:${row.asset.key}:${i}`, symbol: twin ? `${row.asset.symbol} (${shortAddress(row.asset.address!)})` : row.asset.symbol, name: row.catalog ? row.asset.name : [row.asset.name, row.asset.address].filter(Boolean).join(' · '), network: networkName(row.network), address: snapshot.wallets[row.wallet]!.address,
    amount: units === null ? null : formatTokenAmount(units, row.asset.decimals, language), ...source && source.free !== null && source.free === source.least && (source.held.reserved > 0n || source.held.frozen > 0n) ? { available: formatTokenAmount(source.free.toString(), row.asset.decimals, language) } : {},
    code: units === null ? row.unpriced : null, valueUsd: row.valueUsd, why: row.valueUsd === null ? UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'] : null,
    price: row.price };
}); };
const NO_OPENER: GuardianOpener = { wallets: { evm: null, solana: null }, open: () => 'GUARDIAN_PREPARE_UNAVAILABLE' };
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
  const identity = connected ? historyWait(evm, solana) : null;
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
  // The Guardians of the wallet whose positions are on screen: never of another one. A shell that opens no prepared workflow asks for none.
  const guardians = useGuardians({ enabled: connected && Boolean(wallet.guardians), wallet: positions.selected }), watchedAt = useNowTime(), opener = wallet.guardians ?? NO_OPENER;
  const whole = usePortfolioSnapshot(evm, solana, Boolean(wallet.bitcoin)), overall = historyPending ? null : whole.value;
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
  // Liquidity that was locked for good is nobody's to take out: its card states its value, and no sum of what the wallet holds has it.
  const held = groups.flatMap(group => heldValues(group.rows.filter(row => !row.locked), now)), heldPriced = held.filter(value => value !== null).length;
  const inPositions = heldPriced ? sumUsd(held) : null;
  // Only positions the wallet holds are drawn. A protocol or network that could not be read gets no card of its own: one line says the scan is
  // incomplete (so "nothing found" is never read as "nothing held"), and a protocol that is not scanned for this wallet is not mentioned.
  const scanState = positionScanState(positions.scans ?? []), unread = positions.loading ? [] : unreadScans(positions.scans);
  const lines = useMemo((): AssetLine[] => overall ? snapshotLines(overall, language) : holdings.map(holding => ({ key: holdingKey(holding), symbol: holding.symbol, name: holding.name, network: holding.network,
    address: addressOf(holding), amount: holding.displayUnits === null ? null : formatTokenAmount(holding.displayUnits, holding.decimals, language), code: holding.unavailableCode, valueUsd: holding.valueUsd, why: null, price: holding.price })),
  [overall, summary, language]);
  const coinGecko = lines.some(line => line.price?.source === 'COINGECKO'), chainlink = lines.some(line => line.price?.source === 'CHAINLINK'), fixture = lines.some(line => line.price?.source === 'FIXTURE');
  const priceTimes = lines.flatMap(line => line.valueUsd !== null && line.price ? [line.price.observedAt] : []).sort();
  const pricesAt = overall ? formatObservedAt(priceTimes[0] ?? null, language) : portfolio ? formatObservedAt(priceObservedAt(portfolio), language) : null;
  const updated = formatObservedAt(overall?.snapshot.observedAt ?? portfolio?.observedAt ?? null, language);
  const refreshing = balances.loading || whole.loading, refreshAll = () => { balances.refresh(); whole.refresh(); };
  // The figures come in once. Only when the whole portfolio takes long do the connected wallets' balances lead meanwhile, and the state beside the figure says that they are not everything.
  const reading = !overall && !whole.failed && (whole.loading || balances.loading), slow = useSlow(reading), waiting = reading && !slow;
  const leading: Leading = waiting ? { label: tr('Net worth'), usd: null, state: 'waiting', notes: [] } : overall ? { ...withScanGaps(leadingOf(overall, tr), unread, tr), ...whole.failed ? { failed: tr('Refresh failed. Try again.') } : {} }
    : { label: tr(portfolio && partialValuation(portfolio) ? 'Partial balance' : 'Total balance'), usd: portfolio?.pricedTotalUsd ?? null, state: whole.loading || !portfolio && balances.loading ? 'reading' : portfolio ? 'partial' : 'unavailable',
      notes: !portfolio ? [] : [...whole.failed ? [tr('The whole portfolio could not be read now. These are the balances of the connected wallets.')] : [tr('Connected wallets only. Positions and your other wallets are still being read.')],
        ...portfolio.pricedTotalUsd === null && holdings.length ? [tr(portfolio.priceSource ? 'No verified USD price for these assets.' : 'USD values are unavailable on this deployment.')] : []] };
  const shown = overall ? overall.snapshot.coverage.networks : null;
  const empty = shown ? shown.every(network => network.status === 'NOT_ENABLED') ? 'No network is enabled for balance reads on this deployment.' : shown.some(network => network.status === 'COMPLETE' || network.status === 'PARTIAL')
    // Net worth counts a priced token outside the list: "no balances" beside it would not be true.
    ? snapshotGroups(overall!.snapshot).unverified.length ? 'No token of FloFi’s list was found on the networks read.' : 'No balances found on the networks read.' : 'Wallet balances are unavailable right now.'
    : summary && !summary.read.length && !summary.unavailable.length ? 'No network is enabled for balance reads on this deployment.' : summary?.read.length ? 'No balances found on the networks read.' : 'Wallet balances are unavailable right now.';

  return <main id="workspace" className={styles.main} tabIndex={-1} aria-label={label}>
    <div className={styles.column}>
      <h1 className={styles.title}>{tr('Portfolio')}</h1>

      {!connected ? overview.restoring ? <WaitingLine className={styles.state}>{tr('Restoring wallet…')}</WaitingLine> : <p className={styles.state} role="status">{tr('Connect a wallet to see its balances.')}</p> : <>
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

        <Headline leading={leading} language={language}/>
        <div className={styles.stats}>
          {overall ? <Parts {...overall} language={language} scanned={!unread.length}/> : <>
            <PartCard label={tr('In wallets')} part={{ usd: portfolio?.pricedTotalUsd ?? null, complete: !portfolio || !partialValuation(portfolio) }} language={language} busy={balances.loading} waiting={waiting}/>
            {/* Its second line has its place from the start, so nothing below moves when it comes. */}
            <PartCard label={tr('Available')} part={{ usd: null, complete: true }} language={language} busy={whole.loading} waiting={waiting} note={<p className={styles.statNote}>{'\u00a0'}</p>}/>
            <PartCard label={tr('In DeFi positions')} part={{ usd: inPositions, complete: inPositions === null || heldPriced === held.length && scanState === 'complete' && (positions.wallets?.length ?? 0) < 2 }} language={language} busy={positions.loading || whole.loading} waiting={waiting}
              note={!waiting && positions.scans && held.length > 0 ? <p className={styles.statNote}>{heldPriced === held.length ? tr('Verified prices only') : tr('{0} of {1} holdings priced', heldPriced, held.length)}
                {positions.selected && (positions.wallets?.length ?? 0) > 1 && <> · {shortAddress(positions.selected.address)}</>}</p> : undefined}/>
            <PartCard label={tr('Debt')} part={{ usd: null, complete: true }} language={language} busy={whole.loading} waiting={waiting}/></>}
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
              {(overall?.snapshot.mocked ?? portfolio?.mocked) && <span className={styles.pill} data-tone="attention">{tr('Test data (MOCKED)')}</span>}
              {(portfolio || overall || balances.failed || waiting) && <button type="button" className={styles.outline} onClick={refreshAll} disabled={refreshing}>{tr(refreshing && !waiting ? 'Refreshing…' : balances.failed && !portfolio && !overall && !waiting ? 'Retry' : 'Refresh')}</button>}
            </div>
          </div>
          {waiting || !portfolio && !overall ? <p className={styles.panelBody} role={balances.failed ? 'alert' : 'status'}>{balances.failed && !waiting ? tr('Wallet balances are unavailable right now.') : <Waiting>{tr('Reading wallet balances…')}</Waiting>}</p>
            : lines.length === 0 ? <p className={styles.panelBody}>{tr(empty)}</p>
            : <div className={styles.tableWrap} tabIndex={0} role="region" aria-labelledby={assetsId}><table className={styles.table}>
              <thead><tr><th scope="col">{tr('Asset')}</th><th scope="col">{tr('Network')}</th><th scope="col">{tr('Wallet')}</th>
                <th scope="col" className={styles.end}>{tr('Quantity')}</th><th scope="col" className={styles.end}>{tr('Value')}</th></tr></thead>
              <tbody>{lines.map(line => <tr key={line.key}>
                <td title={line.name ?? undefined}>{line.symbol}</td>
                <td>{line.network}</td>
                <td title={line.address ?? undefined}>{line.address ? shortAddress(line.address) : '—'}</td>
                <td className={styles.end} data-code={line.code ?? undefined}>{line.amount ?? tr('Unavailable')}{line.available !== undefined && <small>{tr('Available: {0}', line.available)}</small>}</td>
                <td className={styles.end} title={line.price?.source === 'COINGECKO' ? 'CoinGecko' : line.price?.source === 'CHAINLINK' ? 'Chainlink' : undefined}>{line.valueUsd !== null ? formatUsd(line.valueUsd, language) : '—'}
                  {line.why && <small>{tr(line.why)}</small>}</td>
              </tr>)}</tbody>
            </table></div>}
          {!waiting && (priceTimes.length > 0 && pricesAt || !overall && portfolio && balances.failed) && <div className={styles.panelFoot}>
            {!overall && portfolio && balances.failed && <p className={styles.note} role="alert">{tr('Refresh failed. Try again.')}</p>}
            {priceTimes.length > 0 && pricesAt && <p className={styles.note}>{fixture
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
          {positions.loading && !positions.scans ? <p className={styles.state} role="status"><Waiting>{tr(positions.wallets ? 'Scanning DeFi positions…' : 'Checking wallets for DeFi positions…')}</Waiting></p>
            : positions.wallets === null ? <p className={styles.state} role="alert">{tr('Wallets are temporarily unavailable.')}</p>
            : !positions.wallets.length ? <p className={styles.state} role="status">{tr('Verify or link this wallet to scan its DeFi positions.')}</p>
            : !positions.selected ? null
            : !positions.scans ? <p className={styles.state} role="alert">{tr('DeFi positions are temporarily unavailable.')}</p>
            : <>
              {groups.length > 0 ? <ul className={styles.positions}>{groups.map(group => <PositionCard key={group.key} group={group} now={now} language={language} wallet={wallet} counted={countedValue(group, overall, positions.selected)}
                watching={{ guardians, opener, owner: positions.selected!, now: watchedAt }}/>)}</ul>
                : <p className={styles.state} role="status">{tr(scanState === 'unread' ? 'DeFi positions are temporarily unavailable.'
                  : scanState === 'incomplete' ? 'No positions found. Some scans could not be completed.' : 'No positions found in this scan.')}</p>}
              {groups.length > 0 && scanState !== 'complete' && <p className={styles.note} role="status">{tr('Some scans could not be completed.')}{unread.length > 0 && <> {tr('Could not be read now: {0}.', unread.join(', '))}</>}</p>}
            </>}
        </section>
        {overall && <>
          <PositionFacts snapshot={overall.snapshot} language={language}/>
          <Allocation snapshot={overall.snapshot} language={language}/>
          <BitcoinFacts snapshot={overall.snapshot} language={language}/>
        </>}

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
