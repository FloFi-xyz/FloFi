// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards): the Build Canvas renders a Kamino Lend / Jupiter Lend step on the same Supply / Borrow card with
 * a protocol selector (and, for an asset with several markets, a market selector); an Aave card renders neither. The card's market picker lists the
 * protocol's markets with protocol-native facts from a MOCKED chain read (APR labelled APR, APY labelled derived, "Unavailable" when unread, never
 * zero) and never reads the Aave market. Static rendering only: nothing is signed, sent or read from a network.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMockedJupiterLendChain, readSolanaLendingMarkets, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { editorReducer, initialEditor } from '../domain/editor';
import type { Command } from '../domain/commands';
import { cryptoReviewContext, selectCryptoNetwork, type CryptoSelection } from '../domain/crypto-action-picker';
import { WorkflowCanvas } from './workflow-canvas';
import { LendingReservePicker } from './lending-card-picker';
import { ActionSettingsContent } from './artifact-inspector';

const fixture = vi.hoisted(() => ({ store: null as unknown, read: null as unknown, aaveReads: 0 }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => fixture.store }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: '0x1111111111111111111111111111111111111111' }) }));
vi.mock('../state/solana-lending-reads', () => ({ useSolanaLendingMarkets: (protocol: string) => protocol === 'kamino-lend' || protocol === 'jupiter-lend' ? fixture.read : null }));
vi.mock('./lending-reserve-status', async original => ({ ...await original<typeof import('./lending-reserve-status')>(),
  useAaveReserves: () => { fixture.aaveReads += 1; return null; } }));
vi.mock('@xyflow/react', async () => {
  const React = await import('react');
  return {
    ReactFlow: ({ nodes, nodeTypes }: { nodes: { id: string; data: unknown }[]; nodeTypes: { workflow: React.ComponentType } }) =>
      React.createElement('div', null, nodes.map(node => React.createElement('div', { key: node.id, 'data-card-id': node.id }, React.createElement(nodeTypes.workflow, { data: node.data } as React.Attributes)))),
    NodeToolbar: () => null, MarkerType: { ArrowClosed: 'arrowclosed' }, Background: () => null, Controls: () => null, Handle: () => null,
    Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
    useNodesState: (nodes: unknown) => [nodes, vi.fn(), vi.fn()], useNodesInitialized: () => false,
    useReactFlow: () => ({ fitView: vi.fn() }), useStore: () => '', useStoreApi: () => ({}), useUpdateNodeInternals: () => vi.fn(),
  };
});

const OWNER = '0x1111111111111111111111111111111111111111';
const NOW_S = Math.floor(Date.parse('2026-11-29T04:00:00.000Z') / 1000);
let markets: readonly SolanaLendingMarketView[] = [];
beforeAll(async () => {
  const read = await readSolanaLendingMarkets(createMockedJupiterLendChain({ nowSeconds: NOW_S }).rpc, ['jupiter-lend'], NOW_S * 1000, { provenance: 'MOCKED' });
  expect(read.unavailable).toEqual([]);
  markets = read.markets;
});
function setStore(selection: CryptoSelection, amount = '1') {
  const context = cryptoReviewContext(selection.network);
  const state = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', input: { selection, amount, slippage: '50', beneficiary: OWNER }, source: 'CANVAS', baseRevision: 0 } as Command, context);
  expect(state.error).toBeNull();
  fixture.store = { state, context, canvasLayout: {}, canUndo: false, canRedo: false, dispatch: vi.fn(), propose: vi.fn(), undo: vi.fn(), redo: vi.fn(), moveCanvasNodes: vi.fn(),
    addCanvasCommand: vi.fn(), duplicateCanvasNodes: vi.fn(), editCryptoSelection: vi.fn(), batchSetup: null, batchDrafts: {}, startBatchSetup: vi.fn(), editBatchDraft: vi.fn(),
    discardBatchDraft: vi.fn(), applyBatchDraft: vi.fn(() => null) };
  return state.workflow.nodes.find(node => node.actionType === selection.action)!.nodeId;
}
const render = () => renderToStaticMarkup(createElement(WorkflowCanvas, { selectedId: null, select: vi.fn(), environment: 'mainnet' }));
const card = (html: string, id: string) => { const start = html.indexOf(`data-card-id="${id}"`); return html.slice(start, html.indexOf('data-card-id=', start + 1) > 0 ? html.indexOf('data-card-id=', start + 1) : undefined); };

describe('the Solana lending card on the Build Canvas', () => {
  it('a Kamino Lend Supply card names its provider and market and offers both protocols; an Aave card has no protocol or market selector', () => {
    const id = setStore({ action: 'supply', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, '10');
    const shown = card(render(), id);
    expect(shown).toContain('Kamino Lend');
    expect(shown).toContain('<span class="composer-chain">Solana</span>');
    expect(shown).toContain('role="group" aria-label="Lending protocol"');
    expect(shown).toContain('aria-pressed="true">Kamino Lend</button>');
    expect(shown).toContain('aria-pressed="false">Jupiter Lend</button>');
    expect(shown).toContain('Kamino Main Market · USDC');
    // USDC has one Kamino Lend market: no market selector.
    expect(shown).not.toContain('aria-label="Lending market"');
    const aave = setStore(selectCryptoNetwork('supply', 'Base'), '10');
    const evm = card(render(), aave);
    expect(evm).toContain('Aave V3');
    expect(evm).not.toContain('Lending protocol');
    expect(evm).not.toContain('Lending market');
    expect(evm).not.toContain('Kamino');
    expect(evm).not.toContain('Jupiter Lend');
  });
  it('a Jupiter Lend SOL Supply card offers its three markets explicitly (Earn, the SOL/USDC and SOL/USDT Borrow vaults)', () => {
    const id = setStore({ action: 'supply', network: 'Solana', from: 'SOL', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1' }, '2');
    const shown = card(render(), id);
    expect(shown).toContain('aria-pressed="true">Jupiter Lend</button>');
    expect(shown).toContain('role="group" aria-label="Lending market"');
    expect(shown).toContain('aria-pressed="false">Earn</button>');
    expect(shown).toContain('aria-pressed="true">SOL/USDC</button>');
    expect(shown).toContain('aria-pressed="false">SOL/USDT</button>');
    // The short labels are named in full (final UX review UX-m5): Earn is never collateral; a vault is a Borrow vault.
    expect(shown).toContain('aria-label="Earn (not collateral)" title="Earn (not collateral)" aria-pressed="false">Earn</button>');
    expect(shown).toContain('aria-label="Borrow vault SOL/USDC" title="Borrow vault SOL/USDC" aria-pressed="true">SOL/USDC</button>');
    expect(shown).toContain('Jupiter Lend Borrow · SOL/USDC');
  });
});

describe('the Solana lending market picker', () => {
  const picker = (market: string, kind: 'supply' | 'borrow' = 'supply') => renderToStaticMarkup(createElement(LendingReservePicker, { selected: 'SOL', onSelect: vi.fn(), onSelectMarket: vi.fn(),
    data: { kind, account: null, network: 'Solana', protocol: 'jupiter-lend', market } }));
  it('lists every Jupiter Lend market for the action with protocol-native, labelled facts from the MOCKED read, and never reads the Aave market', () => {
    fixture.read = { markets, failed: false, code: null, loading: false, retry: vi.fn() }; fixture.aaveReads = 0;
    const html = picker('jupiter-lend-earn-sol');
    expect(html).toContain('Test fixture data (MOCKED): not a live market read.');
    for (const market of ['jupiter-lend-earn-sol', 'jupiter-lend-earn-usdc', 'jupiter-lend-earn-usdt', 'jupiter-lend-vault-1', 'jupiter-lend-vault-2']) expect(html).toContain(`data-market="${market}"`);
    expect(html).toContain('aria-label="SOL · Earn (not collateral)"');
    expect(html).toContain('aria-label="SOL · Borrow vault SOL/USDC"');
    // WS02 §8/§9: compact metric rows; the qualifications are hints (hover title + screen-reader text), never body paragraphs.
    expect(html).toMatch(/<dt><span class="solana-lending-metric-hint" title="Base rate read on chain, variable\.[^"]*">Supply APR<span class="sr-only"> \(Base rate read on chain, variable\.[^)]*\)<\/span><\/span><\/dt><dd>\d+\.\d{2}%<\/dd>/);
    expect(html).toMatch(/title="Derived from the APR: not a protocol figure, not a promise\.">Est\. APY/);
    expect(html).toContain('<dt><span class="solana-lending-metric-hint" title="A Jupiter Lend Earn deposit cannot back a loan.">Collateral');
    expect(html).toContain('<dd>No (Earn deposit)</dd>');
    // The read time as HH:MM UTC; its slot and exact instant stay on the element, not in the visible text.
    expect(html).toMatch(/<time dateTime="2026-11-29T[^"]+">Updated at \d{2}:\d{2} UTC<\/time>/);
    expect(html).toMatch(/data-slot="\d+"/);
    expect(html).not.toMatch(/slot \d+|Read at|base rate read on chain|derived from the APR|more than 2 minutes/);
    expect(html).toContain('>Refresh values</button>');
    expect(html).not.toContain('Health factor');
    expect(fixture.aaveReads).toBe(0);
    const vault = picker('jupiter-lend-vault-2', 'borrow');
    expect(vault).toMatch(/>Borrow APR<span class="sr-only">[^<]*<\/span><\/span><\/dt><dd>-?\d+\.\d{2}%<\/dd>/);
    expect(vault).toContain('<dt>Isolated vault</dt><dd>SOL collateral · USDT debt</dd>');
    expect(vault).toMatch(/<dt>Max LTV<\/dt><dd>\d+\.\d{2}%<\/dd><\/div><div data-metric="liquidation"><dt>Liquidation threshold<\/dt><dd>\d+\.\d{2}%<\/dd>/);
    // The Aave picker still reads its own market (the guard above is real).
    renderToStaticMarkup(createElement(LendingReservePicker, { selected: 'USDC', onSelect: vi.fn(), data: { kind: 'supply', account: null, network: 'Base' } }));
    expect(fixture.aaveReads).toBe(1);
  });
  it('an unread protocol says so and shows nothing as zero', () => {
    fixture.read = { markets: null, failed: true, code: null, loading: false, retry: vi.fn() };
    const html = picker('jupiter-lend-earn-usdc');
    expect(html).toContain('Live Jupiter Lend market data is unavailable right now. You can still choose a market; Simulate reads it on chain.');
    expect(html).toContain('Supply APR Unavailable');
    expect(html).toContain('Live market data is unavailable right now: nothing is shown as zero.');
    expect(html).not.toMatch(/0\.00%/);
    fixture.read = { markets: null, failed: true, code: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED', loading: false, retry: vi.fn() };
    const off = picker('jupiter-lend-earn-usdc');
    expect(off).toContain('Jupiter Lend markets are not enabled on this deployment.');
    expect(off).not.toContain('Try again');
  });
});

describe('the Solana lending step settings', () => {
  it('a Kamino Lend Repay step offers protocol, market, amount, FULL repay and its position, with the market facts — never an Aave form', () => {
    fixture.read = { markets: null, failed: true, code: null, loading: false, retry: vi.fn() };
    const id = setStore({ action: 'repay', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, '3');
    const html = renderToStaticMarkup(createElement(ActionSettingsContent, { selectedId: id, select: vi.fn() }));
    expect(html).toContain('aria-label="Lending settings"');
    expect(html).toContain('aria-pressed="true">Kamino Lend</button>');
    expect(html).toContain('<option value="kamino-main-usdc" selected="">USDC · Main Market</option>');
    expect(html).toContain('value="3"');
    expect(html).toContain('Repay the whole debt (the amount above is the most this step may spend)');
    expect(html).toContain('Your position in this market (found and bound at Simulate)');
    expect(html).toContain('<dt>Borrow APR</dt><dd>Unavailable</dd>');
    expect(html).not.toContain('Updated at');
    expect(html).not.toContain('Aave');
    expect(html).not.toContain('This step is configured through its workflow review.');
  });
  it('a Jupiter Lend Earn withdrawal has no position to choose', () => {
    const id = setStore({ action: 'withdraw', network: 'Solana', from: 'SOL', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-sol' }, '1');
    const html = renderToStaticMarkup(createElement(ActionSettingsContent, { selectedId: id, select: vi.fn() }));
    expect(html).toContain('Withdraw everything');
    expect(html).toContain('A Jupiter Lend Earn deposit has no position');
    expect(html).not.toContain('A specific position address');
  });
  // Cards review follow-up: the first read claims nothing; a drafted card change locks the mode and position controls until it is applied.
  it('while the first market read is in flight it says it is reading — never "unavailable" — and shows no facts', () => {
    fixture.read = { markets: null, failed: false, code: null, loading: true, retry: vi.fn() };
    const id = setStore({ action: 'repay', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, '3');
    const html = renderToStaticMarkup(createElement(ActionSettingsContent, { selectedId: id, select: vi.fn() }));
    expect(html).toContain('Reading the Kamino Lend markets…');
    expect(html).not.toContain('unavailable right now');
    expect(html).not.toContain('Borrow APR');
  });
  it('a drafted card change (amount or selection) disables the FULL toggle and the position choice until it is applied or cancelled', () => {
    fixture.read = { markets: null, failed: true, code: null, loading: false, retry: vi.fn() };
    const id = setStore({ action: 'repay', network: 'Solana', from: 'USDC', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, '3');
    const store = fixture.store as Record<string, unknown>;
    const clean = renderToStaticMarkup(createElement(ActionSettingsContent, { selectedId: id, select: vi.fn() }));
    expect(clean).not.toMatch(/<input type="checkbox"[^>]*disabled/);
    expect(clean).not.toContain('Apply or cancel the card’s change');
    fixture.store = { ...store, amountInputs: { [id]: '4' } };
    const drafted = renderToStaticMarkup(createElement(ActionSettingsContent, { selectedId: id, select: vi.fn() }));
    expect(drafted).toMatch(/<input type="checkbox"[^>]*disabled=""/);
    expect(drafted.match(/<input type="radio"[^>]*disabled=""/g)).toHaveLength(2);
    expect(drafted).toContain('Apply or cancel the card’s change before changing the amount mode or the position.');
    // BUILD-FLOFI-PRODUCT-FIX-006 (P03): the change applies by itself, so nothing asks for Enter any more.
    expect(drafted).not.toContain('Press Enter');
  });

  it('the market facts show a negative APR read on chain signed (never "Unavailable") and why a Borrow card does not offer a market', async () => {
    const { SolanaLendingMarketFacts } = await import('./lending-reserve-status');
    const { solanaLendingCardCatalog } = await import('../domain/lending-card-catalog');
    const { solanaLendingMarketOption } = await import('../domain/solana-lending-authoring');
    const option = solanaLendingMarketOption('kamino-main-usdc', 'borrow')!;
    const view = { protocol: 'kamino-lend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE', marketId: option.marketId, market: option.market, label: option.label,
      status: 'ACTIVE', asset: { mint: option.asset.mint, symbol: 'USDC', decimals: 6, amount: '0' }, debt: null, operations: ['supply', 'repay', 'withdraw'], supplyAprBps: -125,
      borrowAprBps: -40, rewardsAprBps: null, incentives: 'NONE', utilizationBps: 9900, totalSupply: '1', totalBorrow: '1', availableLiquidity: '0', depositCapRemaining: null,
      borrowCapRemaining: null, maxLtvBps: 8000, liquidationThresholdBps: 8500, liquidationMaxLimitBps: null, borrowFactorPct: 100, liquidationPenaltyBps: 100,
      collateralEligible: true, price: '1', priceQuote: 'USD', slot: 7, observedAt: '2026-11-29T04:00:00.000Z', provenance: 'MOCKED',
      notes: ['BORROW_FEE_UNSUPPORTED', 'UTILIZATION_BORROW_BLOCKED'] } as unknown as SolanaLendingMarketView;
    const entry = solanaLendingCardCatalog('borrow', 'kamino-lend', { markets: [view], failed: false, loading: false }).entries.find(e => e.marketId === 'kamino-main-usdc')!;
    const shown = renderToStaticMarkup(createElement(SolanaLendingMarketFacts, { entry }));
    expect(shown).toMatch(/>Borrow APR<span class="sr-only"> \(Base rate read on chain, variable\.\)<\/span><\/span><\/dt><dd>-0\.40%<\/dd>/);
    expect(shown).not.toMatch(/data-metric="apr"><dt>[^]*?<\/dt><dd>Unavailable/);
    expect(shown).toContain('the reserve charges a borrow fee that FloFi does not include in its Review.');
    expect(shown).toContain('its utilization is at the protocol’s borrowing limit.');
    expect(shown).not.toMatch(/health factor|\bsafe\b|guarantee/i);
    // Kamino Lend names its limits as LTVs, as its Review and the Dashboard do (final UX review UX-m6): a Supply card shows its collateral parameters.
    const supply = solanaLendingCardCatalog('supply', 'kamino-lend', { markets: [{ ...view, operations: ['supply', 'borrow', 'repay', 'withdraw'] } as SolanaLendingMarketView],
      failed: false, loading: false }).entries.find(e => e.marketId === 'kamino-main-usdc')!;
    const facts = renderToStaticMarkup(createElement(SolanaLendingMarketFacts, { entry: supply }));
    expect(facts).toContain('<dt>Max LTV</dt><dd>80.00%</dd></div><div data-metric="liquidation"><dt>Liquidation LTV</dt><dd>85.00%</dd>');
    expect(facts).not.toContain('Liquidation threshold');
  });
  it('an unread market never claims its rate was read on chain nor a read time; the facts are localized in Portuguese; a read older than 2 minutes is labelled outdated', async () => {
    const { SolanaLendingMarketFacts } = await import('./lending-reserve-status');
    const { solanaLendingCardCatalog } = await import('../domain/lending-card-catalog');
    const { LocaleProvider } = await import('../i18n/locale');
    const unread = solanaLendingCardCatalog('supply', 'jupiter-lend', { markets: null, failed: true, loading: false }).entries.find(e => e.marketId === 'jupiter-lend-earn-usdc')!;
    const off = renderToStaticMarkup(createElement(SolanaLendingMarketFacts, { entry: unread }));
    expect(off).toContain('<dt>Supply APR</dt><dd>Unavailable</dd>'); expect(off).not.toContain('Base rate read on chain');
    expect(off).not.toContain('Updated at'); expect(off).not.toContain('<time');
    const live = solanaLendingCardCatalog('supply', 'jupiter-lend', { markets, failed: false, loading: false }).entries.find(e => e.marketId === 'jupiter-lend-earn-usdc')!;
    vi.useFakeTimers(); vi.setSystemTime(Date.parse(live.observedAt!) + 60_000);
    try {
      const fresh = renderToStaticMarkup(createElement(SolanaLendingMarketFacts, { entry: live, onRefresh: vi.fn() }));
      expect(fresh).not.toContain('data-stale'); expect(fresh).not.toContain('Outdated values');
      expect(fresh).toContain('>Refresh values</button>');
      const pt = renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: 'PT', children: createElement(SolanaLendingMarketFacts, { entry: live, onRefresh: vi.fn() }) }));
      expect(pt).toMatch(/title="Taxa base lida na rede, variável\.[^"]*">APR de depósito<span class="sr-only">[^<]*<\/span><\/span><\/dt><dd>\d+,\d{2}%<\/dd>/);
      expect(pt).toMatch(/>Atualizado às \d{2}:\d{2} UTC<\/time>/);
      expect(pt).toContain('>Atualizar valores</button>');
      expect(pt).not.toMatch(/\d\.\d{2}%/);
      vi.setSystemTime(Date.parse(live.observedAt!) + 121_000);
      const stale = renderToStaticMarkup(createElement(SolanaLendingMarketFacts, { entry: live, onRefresh: vi.fn() }));
      expect(stale).toContain('data-stale="true"');
      expect(stale).toContain('data-market-stale="true">Outdated values</span>');
      expect(stale).toMatch(/>Updated at \d{2}:\d{2} UTC<\/time>/);
      expect(stale).toContain('>Refresh values</button>');
      const stalePt = renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: 'PT', children: createElement(SolanaLendingMarketFacts, { entry: live }) }));
      expect(stalePt).toContain('>Valores desatualizados</span>');
    } finally { vi.useRealTimers(); }
  });
});
