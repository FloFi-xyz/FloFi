// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PositionScan } from '../../domain/defi-positions';
import { LocaleProvider } from '../../i18n/locale';
import { DefiPositions, LendingActionForm, lendingTargetAmountText, liquidityPositionActions, liquidityPositionChoiceFor, liquidityPositionPoolOf, PositionResults,
  PreparationRefusal } from './defi-positions';
import { readFileSync } from 'node:fs';
import { read } from './defi-positions';
import { liquidityPositionChoiceValid, type LiquidityPositionView } from '../../domain/liquidity-positions';
import { lendingPositionTargets, type LendingPositionAmount, type LendingPositionView } from '../../domain/solana-lending-positions';

const scan = (status: PositionScan['status']): PositionScan => ({ protocol: 'Aave V3', network: 'Ethereum', chain: 'eip155:1',
  status, observedAt: null, provenance: 'PUBLIC_MAINNET', positions: [] });
afterEach(() => vi.useRealTimers());

describe('Dashboard positions rendering', () => {
  it('discloses the read-only section in EN and PT before loading wallets', () => {
    const english = renderToStaticMarkup(<DefiPositions evm={null} solana={null}/>);
    expect(english).toMatch(/<h2[^>]*><button type="button"[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*>My DeFi Positions<\/button><\/h2>/);
    expect(english).not.toContain('Checking wallets');
    const portuguese = renderToStaticMarkup(<LocaleProvider initialLanguage="PT"><DefiPositions evm={null} solana={null}/></LocaleProvider>);
    expect(portuguese).toContain('Minhas posições DeFi');
  });
  it('reserves the empty label for complete scans', () => {
    expect(renderToStaticMarkup(<PositionResults scans={[scan('COMPLETE')]}/>)).toContain('No positions found in this scan.');
    for (const status of ['PARTIAL', 'UNAVAILABLE', 'UNSUPPORTED', 'NETWORK_UNAVAILABLE'] as const) {
      expect(renderToStaticMarkup(<PositionResults scans={[scan(status)]}/>)).not.toContain('No positions found');
    }
    expect(renderToStaticMarkup(<PositionResults scans={[scan('PARTIAL')]}/>)).toContain('Partial scan');
    expect(renderToStaticMarkup(<PositionResults scans={[scan('UNSUPPORTED')]}/>)).toContain('Protocol unsupported');
  });
  it('a lending flow switched off is shown exactly like the Orca mainnet scan with its flow off (parity: the panel stays, it says the network is unavailable)', () => {
    const off = (protocol: PositionScan['protocol']): PositionScan => ({ protocol, network: 'Solana', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', status: 'NETWORK_UNAVAILABLE',
      observedAt: null, provenance: null, positions: [] });
    const markup = renderToStaticMarkup(<PositionResults scans={[off('Orca Whirlpools'), off('Kamino Lend'), off('Jupiter Lend')]}/>);
    for (const protocol of ['Orca Whirlpools', 'Kamino Lend', 'Jupiter Lend']) expect(markup).toContain(`aria-label="${protocol} · Solana"`);
    expect(markup.match(/Network is unavailable for position reads on this deployment\./g)).toHaveLength(3);
    expect(markup).not.toContain('No positions found');
  });
  it('shows debt as debt and hides expired prices', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T12:00:00.000Z'));
    const available = [{ ...scan('COMPLETE'), positions: [{ id: 'debt', type: 'VARIABLE_DEBT' as const, assets: [{
      address: '0x' + '3'.repeat(40), symbol: 'USDC', decimals: 6, units: '2500000', valuation: {
        usd: '2.51', observedAt: '2026-11-18T11:59:00.000Z', expiresAt: '2026-11-18T12:01:00.000Z',
      },
    }] }] }];
    const valued = renderToStaticMarkup(<PositionResults scans={available}/>);
    expect(valued).toContain('Variable debt');
    expect(valued).toContain('2.5 USDC');
    expect(valued).toContain('≈ $2.51 (Chainlink)');
    vi.setSystemTime(new Date('2026-11-18T12:01:00.000Z'));
    const expired = renderToStaticMarkup(<PositionResults scans={available}/>);
    expect(expired).not.toContain('$2.51');
    expect(expired).toContain('Valuation unavailable');
  });
});

/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a verified liquidity position's facts and its capability-driven, prepare-only actions. */
describe('Dashboard liquidity position actions', () => {
  const NPM = '0x03a520b32c04bf3beef7beb72e919cf822ed34f1', OWNER = '0x5555555555555555555555555555555555555555';
  const uniswap = (patch: Partial<LiquidityPositionView> = {}): LiquidityPositionView => ({
    ref: { protocol: 'UNISWAP_V3', chain: 'eip155:8453', network: 'Base', manager: NPM, pool: '0x' + '4'.repeat(40), positionId: '42', owner: OWNER },
    token0: { symbol: 'USDC', address: '0x' + '1'.repeat(40), decimals: 6 }, token1: { symbol: 'cbBTC', address: '0x' + '2'.repeat(40), decimals: 8 }, feeTier: 500,
    tickLower: -71_090, tickUpper: -67_080, price: { base: 'cbBTC', quote: 'USDC' }, lowerPrice: '81000', upperPrice: '121000', currentPrice: '100000',
    rangeState: 'IN_RANGE', liquidity: '5000000000', principal: ['12000000', '9000'], recordedOwed: ['7', '0'], collectable: ['1234', '56'], status: 'OPEN',
    manageable: { ok: true }, operations: ['COLLECT', 'DECREASE', 'EXIT'], observedAt: '2026-11-18T12:00:00.000Z', observedAtHeight: 1, ...patch });
  const orca = (patch: Partial<LiquidityPositionView> = {}): LiquidityPositionView => uniswap({ ref: { protocol: 'ORCA', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    network: 'Solana', manager: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', pool: 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ', positionId: 'Fm7mfcbKeHsUo2u8nDWjpcAfNudKk7XqzGu1QW8k6PJx',
    owner: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }, ...patch });
  const scans = (liquidity: LiquidityPositionView): PositionScan[] => [{ ...scan('COMPLETE'), protocol: 'Uniswap V3', network: 'Base', chain: 'eip155:8453',
    positions: [{ id: liquidity.ref.positionId, type: 'LIQUIDITY', assets: [], liquidity }] }];
  const prepare = vi.fn(() => null);

  it('shows range and state, current price, liquidity status, principal, recorded owed tokens and fees, collectable now and last verified (EN and PT)', () => {
    const html = renderToStaticMarkup(<PositionResults scans={scans(uniswap())} prepare={prepare}/>);
    // P03 (BUILD-FLOFI-PRODUCT-FIX-002): prices are shown short in the reader's separators (exact bounds in the title); a protocol link is added.
    for (const text of ['Range', '81,000 – 121,000 USDC per cbBTC', 'In range', 'Current price', '100,000 USDC per cbBTC', 'View on Uniswap',
      'href="https://app.uniswap.org/positions/v3/base/42"', 'rel="noopener noreferrer"', 'Liquidity', 'Open (has liquidity)', 'Principal', '12 USDC',
      'Owed tokens and fees (recorded)', 'Collectable now', 'Last verified']) expect(html, text).toContain(text);
    expect(html).not.toMatch(/\byield\b/i);
    const empty = renderToStaticMarkup(<PositionResults scans={scans(uniswap({ status: 'EMPTY', rangeState: 'BELOW_RANGE', collectable: null, currentPrice: null, operations: ['EXIT'] }))} prepare={prepare}/>);
    for (const text of ['Empty (no liquidity)', 'Out of range (below)', 'Unavailable']) expect(empty, text).toContain(text);
    const pt = renderToStaticMarkup(<LocaleProvider initialLanguage="PT"><PositionResults scans={scans(uniswap())} prepare={prepare}/></LocaleProvider>);
    for (const text of ['Tokens devidos e taxas (registrados)', 'Coletável agora', 'Dentro da faixa', 'Coletar taxas', 'Remover liquidez', 'Fechar posição', 'Última verificação'])
      expect(pt, text).toContain(text);
    expect(pt).not.toMatch(/rendimento/i);
    // The status is the adjective ("Aberta"), never the buttons' verb "Abrir"; the price unit reads "por", never an English "per".
    for (const text of ['Aberta (com liquidez)', '81.000 – 121.000 USDC por cbBTC', '100.000 USDC por cbBTC', 'Ver em Uniswap']) expect(pt, text).toContain(text);
    expect(pt).not.toMatch(/Abrir|\bper\b/);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('shows what the protocol owes beside the fees, says when it could not be read, leaves out what is nothing, and says that locked liquidity is locked (EN and PT)', () => {
    const at = '2026-12-27T12:00:00.000Z', reward = (units: string, more: object = {}) => ({ address: 'KmnoTestMint11111111111111111111111111111111', symbol: 'KMNO', decimals: 6, units, ...more });
    const shown = (patch: Partial<PositionScan['positions'][number]>, language: 'EN' | 'PT' = 'EN') => { const [only] = scans(uniswap());
      return renderToStaticMarkup(<LocaleProvider initialLanguage={language}><PositionResults scans={[{ ...only!, positions: [{ ...only!.positions[0]!, ...patch }] }]} prepare={prepare}/></LocaleProvider>); };
    expect(shown({ rewards: { state: 'READ', observedAt: at, items: [reward('2500000', { recorded: true, waiting: true })] } })).toMatch(/Rewards to claim · not claimable yet.*≥ .*2\.5/s);
    expect(shown({ rewards: { state: 'UNREAD', code: 'KAMINO_FARMS_UNAVAILABLE' } })).toMatch(/Rewards to claim<\/dt><dd>Unavailable/);
    // None that was only recorded is not known to be none.
    expect(shown({ rewards: { state: 'READ', observedAt: at, items: [reward('0', { recorded: true })] } })).toMatch(/Rewards to claim<\/dt><dd[^>]*>— KMNO/);
    for (const patch of [{}, { rewards: { state: 'READ', observedAt: at, items: [reward('0')] } as const }, { rewards: { state: 'IN_DEPOSIT' } as const }]) expect(shown(patch)).not.toContain('Rewards to claim');
    expect(shown({ locked: true })).toContain('Locked for good'); expect(shown({ locked: true, liquidity: uniswap({ manageable: { ok: false, reason: 'LIQUIDITY_LOCKED' }, operations: [] }) })).not.toContain('FloFi cannot prepare'); expect(shown({ locked: true, rewards: { state: 'READ', observedAt: at, items: [reward('2500000')] } }, 'PT')).toMatch(/Travada para sempre.*Recompensas a resgatar/s);
  });
  it('offers only the actions the verified view lists, and none without a hand-off or for an unmanageable position', () => {
    const all = renderToStaticMarkup(<PositionResults scans={scans(uniswap())} prepare={prepare}/>);
    for (const label of ['Collect fees', 'Remove liquidity', 'Close position']) expect(all, label).toContain(`>${label}</button>`);
    expect(all).toContain('These actions prepare the workflow only.');
    const exitOnly = renderToStaticMarkup(<PositionResults scans={scans(uniswap({ operations: ['EXIT'] }))} prepare={prepare}/>);
    expect(exitOnly).toContain('>Close position</button>');
    expect(exitOnly).not.toContain('>Collect fees</button>');
    expect(exitOnly).not.toContain('>Remove liquidity</button>');
    expect(renderToStaticMarkup(<PositionResults scans={scans(uniswap())}/>)).not.toContain('</button>');
    const blocked = renderToStaticMarkup(<PositionResults scans={scans(uniswap({ manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, operations: [] }))} prepare={prepare}/>);
    expect(blocked).toContain('FloFi cannot verify this pool');
    expect(blocked).not.toContain('</button>');
    expect(liquidityPositionActions(uniswap({ manageable: { ok: false, reason: 'REWARDS_UNSUPPORTED' } }))).toEqual([]);
  });

  it('each action prepares exactly the owner\'s choice: close only on "Close position", a 100% removal keeps the Uniswap NFT, an Orca exit always closes', () => {
    const view = uniswap();
    expect(liquidityPositionChoiceFor(view, 'COLLECT')).toEqual({ position: view.ref, operation: 'COLLECT', partBps: null, close: false });
    expect(liquidityPositionChoiceFor(view, 'REMOVE', 2_500)).toEqual({ position: view.ref, operation: 'DECREASE', partBps: 2_500, close: false });
    expect(liquidityPositionChoiceFor(view, 'REMOVE', 10_000)).toEqual({ position: view.ref, operation: 'EXIT', partBps: null, close: false });
    expect(liquidityPositionChoiceFor(view, 'CLOSE')).toEqual({ position: view.ref, operation: 'EXIT', partBps: null, close: true });
    expect(liquidityPositionChoiceFor(uniswap({ operations: ['EXIT'] }), 'COLLECT')).toBeNull();
    const pool = orca();
    expect(liquidityPositionChoiceFor(pool, 'REMOVE', 10_000)).toBeNull();
    expect(liquidityPositionChoiceFor(pool, 'CLOSE')).toEqual({ position: pool.ref, operation: 'EXIT', partBps: null, close: true });
    for (const action of ['COLLECT', 'REMOVE', 'CLOSE'] as const) for (const v of [view, pool]) {
      const choice = liquidityPositionChoiceFor(v, action);
      if (choice) expect(liquidityPositionChoiceValid(choice)).toBe(true);
    }
    // The node is prepared on the verified pool and range; an unavailable principal is never invented.
    expect(liquidityPositionPoolOf(uniswap({ principal: [null, '9000'] }))).toMatchObject({ feeTier: 500, tickLower: -71_090, tickUpper: -67_080, amount0: '0', amount1: '9000', slippageBps: 100 });
  });

  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 within the Editor: the open workflow's rules (the shell's `positionPreparationRefusal`) as the owner reads them.
  it('a refused preparation says why: other steps (start a new workflow, an explicit click), a workflow still executing (nothing changed), or a failure (EN and PT)', () => {
    const startNew = vi.fn();
    const other = renderToStaticMarkup(<PreparationRefusal code="POSITION_WORKFLOW_HAS_OTHER_STEPS" startNew={startNew}/>);
    expect(other).toContain('Your current workflow has other steps.');
    expect(other).toContain('>Start a new workflow</button>');
    const executing = renderToStaticMarkup(<PreparationRefusal code="POSITION_WORKFLOW_EXECUTING" startNew={startNew}/>);
    expect(executing).toContain('Your current workflow is still being executed or checked. Follow it in Operate;');
    expect(executing).not.toMatch(/<button/);
    expect(renderToStaticMarkup(<PreparationRefusal code="SOMETHING_UNEXPECTED" startNew={startNew}/>)).toContain('This position could not be prepared.');
    // P04 (BUILD-FLOFI-PRODUCT-FIX-002): a known refusal says what happened and what to do, never only the generic failure.
    expect(renderToStaticMarkup(<PreparationRefusal code="LIQUIDITY_POSITION_CHOICE_INVALID" startNew={startNew}/>)).toContain('Refresh the positions and try again; nothing was sent.');
    expect(renderToStaticMarkup(<PreparationRefusal code="LIQUIDITY_POSITION_UNAVAILABLE" startNew={startNew}/>)).toContain('Position actions are not available on this page right now.');
    const pt = renderToStaticMarkup(<LocaleProvider initialLanguage="PT"><PreparationRefusal code="POSITION_WORKFLOW_EXECUTING" startNew={startNew}/>
      <PreparationRefusal code="POSITION_WORKFLOW_HAS_OTHER_STEPS" startNew={startNew}/></LocaleProvider>);
    expect(pt).toContain('Acompanhe-o em Operar');
    expect(pt).toContain('Iniciar um novo fluxo');
    expect(startNew).not.toHaveBeenCalled();
  });

  it('the actions only prepare: the component reaches no runtime, wallet or server action, and keeps its wrapping layout (PR #210 .ux-row unchanged)', () => {
    const source = readFileSync(new URL('./defi-positions.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/\.\.\/(?:app|state|wallet|server)\//);
    expect(source).not.toMatch(/eth_sendTransaction|signTransaction|simulate\(|execute\(/);
    const css = readFileSync(new URL('./defi-positions.module.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.actions \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.facts \{[^}]*repeat\(auto-fit, minmax\(min\(100%/);
    const page = readFileSync(new URL('../../app/approved-ux-pages.css', import.meta.url), 'utf8');
    expect(page).toContain('.ux-page .ux-row{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;min-width:0;padding:12px 0}');
  });
});

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend positions on the Dashboard — protocol-native risk with its own labels (never
 * an Aave health factor), "Unavailable" for every unread value (never zero), freshness and identifiers, read-only positions, partial-coverage
 * notices, MOCKED labelling, and prepare-only actions offered only from what was read and only with the Editor hand-off.
 */
describe('Dashboard Solana lending positions', () => {
  const OWNER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', OBLIGATION = 'Fm7mfcbKeHsUo2u8nDWjpcAfNudKk7XqzGu1QW8k6PJx';
  const VAULT_POSITION = 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ', CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', JL_USDC = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D';
  const amount = (patch: Partial<LendingPositionAmount> & Pick<LendingPositionAmount, 'marketId' | 'symbol' | 'mint' | 'decimals' | 'units'>): LendingPositionAmount =>
    ({ valueUsd: null, aprBps: null, rewardsAprBps: null, withdrawableUnits: null, repayAllUnits: null, ...patch });
  const kamino = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({
    ref: { protocol: 'kamino-lend', chain: CHAIN, kind: 'KAMINO_OBLIGATION', positionId: OBLIGATION, owner: OWNER }, marketId: null, label: 'Kamino Main Market',
    identifiers: [{ kind: 'OBLIGATION', value: OBLIGATION }],
    supplied: [amount({ marketId: 'kamino-main-sol', symbol: 'SOL', mint: WSOL, decimals: 9, units: '2000000000', aprBps: 412, valueUsd: '300.000000' })],
    borrowed: [amount({ marketId: 'kamino-main-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: '100000000', aprBps: 655, repayAllUnits: '100200000' })],
    collateralValue: { kind: 'USD', amount: '300.000000' }, debtValue: { kind: 'USD', amount: '100.000001' }, borrowCapacity: { kind: 'USD', amount: '122.000000' },
    risk: { model: 'KAMINO_LTV', ltvBps: 3_333, maxLtvBps: 7_400, liquidationLtvBps: 7_500 }, manageable: true, readOnly: null, slot: 475_207_100,
    ratesObservedAt: '2026-11-29T04:00:00.000Z', ratesSlot: 475_207_090, ...patch });
  const vault = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({ ...kamino(),
    ref: { protocol: 'jupiter-lend', chain: CHAIN, kind: 'JUPITER_VAULT', positionId: VAULT_POSITION, owner: OWNER }, marketId: 'jupiter-lend-vault-1',
    label: 'Jupiter Lend Borrow · SOL/USDC', identifiers: [{ kind: 'VAULT', value: '1' }, { kind: 'POSITION', value: VAULT_POSITION }, { kind: 'POSITION_NFT', value: '1001' }],
    supplied: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'SOL', mint: WSOL, decimals: 9, units: '1000000000' })],
    borrowed: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'USDC', mint: USDC, decimals: 6, units: '10000000', repayAllUnits: '10000500' })],
    collateralValue: { kind: 'TOKEN', units: '150000000', symbol: 'USDC', decimals: 6 }, debtValue: { kind: 'TOKEN', units: '10000000', symbol: 'USDC', decimals: 6 },
    borrowCapacity: null, risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: 666, collateralFactorBps: 7_500, liquidationThresholdBps: 8_000, liquidationMaxLimitBps: 9_000 }, ...patch });
  const earn = (patch: Partial<LendingPositionView> = {}): LendingPositionView => ({ ...kamino(),
    ref: { protocol: 'jupiter-lend', chain: CHAIN, kind: 'JUPITER_EARN', positionId: JL_USDC, owner: OWNER }, marketId: 'jupiter-lend-earn-usdc', label: 'Jupiter Lend Earn · USDC',
    identifiers: [{ kind: 'SHARE_MINT', value: JL_USDC }, { kind: 'SHARES', value: '4800000' }],
    supplied: [amount({ marketId: 'jupiter-lend-earn-usdc', symbol: 'USDC', mint: USDC, decimals: 6, units: '5000000', aprBps: 510, rewardsAprBps: 120, withdrawableUnits: '5000000' })],
    borrowed: [], collateralValue: null, debtValue: null, borrowCapacity: null, risk: { model: 'NONE' }, ...patch });
  const rows = (view: LendingPositionView) => [
    ...view.supplied.length ? [{ id: `${view.ref.positionId}:S`, type: 'SUPPLIED' as const, assets: view.supplied.map(e => ({ address: e.mint, symbol: e.symbol, decimals: e.decimals,
      units: e.units, valuation: null })), collateralEnabled: view.ref.kind !== 'JUPITER_EARN', lending: view }] : [],
    ...view.borrowed.length ? [{ id: `${view.ref.positionId}:D`, type: 'VARIABLE_DEBT' as const, assets: view.borrowed.map(e => ({ address: e.mint, symbol: e.symbol,
      decimals: e.decimals, units: e.units, valuation: null })), lending: view }] : []];
  const lendingScan = (protocol: 'Kamino Lend' | 'Jupiter Lend', views: readonly LendingPositionView[], patch: Partial<PositionScan> = {}): PositionScan[] =>
    [{ protocol, network: 'Solana', chain: CHAIN, status: 'COMPLETE', observedAt: '2026-11-29T04:00:05.000Z', provenance: 'MOCKED', positions: views.flatMap(rows), ...patch }];
  const prepareLending = vi.fn(() => null);

  it('a Kamino Lend obligation: rows, APR, collateral, debt, capacity, LTV vs max LTV vs liquidation LTV, freshness and identifiers — never a health factor (EN and PT)', () => {
    const html = renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino()])}/>);
    for (const text of ['Kamino Lend · Solana', 'Test data (MOCKED)', 'Kamino Main Market', 'Supplied as collateral', 'Borrowed (variable rate)', 'Supply rate (APR) · SOL',
      '4.12%', 'Borrow rate (APR) · USDC', '6.55%', 'Collateral value', '$300.00 (Kamino Lend oracle)', 'Outstanding debt', '$100.01 (Kamino Lend oracle)', 'Accrued interest',
      'Borrowing capacity (protocol limit)', 'Loan-to-value (LTV)', '33.33%', 'Max LTV (borrow limit)', '74%', 'Liquidation LTV', '75%', 'Available to withdraw · SOL',
      'Checked at Simulate (it depends on your debt)', 'Obligation', 'Position read', 'At slot 475207100', 'Rates read', '(slot 475207090)', 'Last scanned',
      'not an Aave health factor']) expect(html, text).toContain(text);
    expect(html).not.toMatch(/Health factor/);
    expect(html).not.toContain('</button>');
    const pt = renderToStaticMarkup(<LocaleProvider initialLanguage="PT"><PositionResults scans={lendingScan('Kamino Lend', [kamino()])} prepareLending={prepareLending}/></LocaleProvider>);
    for (const text of ['Dados de teste (MOCKED)', 'Depositado como garantia', 'Tomado emprestado (taxa variável)', 'Taxa de depósito (APR) · SOL', 'Valor da garantia',
      'Dívida em aberto', 'Relação empréstimo/valor (LTV)', 'LTV máximo (limite de empréstimo)', 'LTV de liquidação', 'Adicionar depósito', 'Pagar tudo', 'Obrigação',
      'Os incentivos do protocolo não estão incluídos nestes números.'])
      expect(pt, text).toContain(text);
    expect(pt).not.toMatch(/Fator de saúde|Health factor/);
  });

  it('a Jupiter Lend vault shows debt ratio vs collateral factor vs liquidation threshold; an Earn deposit is not collateral and has no risk metric; unread values are "Unavailable"', () => {
    const html = renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [vault(), earn()])}/>);
    for (const text of ['Jupiter Lend Borrow · SOL/USDC', 'Debt ratio', '6.66%', 'Max LTV (collateral factor)', 'Liquidation threshold', '80%', 'Liquidation max limit',
      '(vault oracle price)', 'Vault', 'Position NFT', 'Jupiter Lend Earn · USDC', 'Supplied (Earn)', 'Rewards (APR, separate from the rate) · USDC', '1.2%',
      'Not collateral (an Earn deposit never backs a loan)', 'None: an Earn deposit is not collateral and has no debt', 'Share token (jlToken)', 'Shares', '4800000'])
      expect(html, text).toContain(text);
    expect(html).not.toMatch(/Health factor/);
    // Unread: rates, capacity, risk values — each "Unavailable", never 0.
    const unread = renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [vault({ supplied: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'SOL',
      mint: WSOL, decimals: 9, units: null })], collateralValue: null, ratesObservedAt: null, ratesSlot: null,
      risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: null, collateralFactorBps: null, liquidationThresholdBps: null, liquidationMaxLimitBps: null } })])}/>);
    expect(unread).toContain('SOL: amount unavailable');
    expect(unread.match(/>Unavailable</g)?.length ?? 0).toBeGreaterThanOrEqual(8);
    expect(unread).not.toMatch(/>0%<|>0 SOL</);
  });

  it('offers Add supply / Borrow / Repay / Withdraw / Repay all only from what was read and only with the Editor hand-off; a read-only position says why and offers nothing', () => {
    const offered = renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino()])} prepareLending={prepareLending}/>);
    for (const label of ['Add supply', 'Borrow', 'Repay', 'Withdraw', 'Repay all']) expect(offered, label).toContain(`>${label}</button>`);
    expect(offered).not.toContain('>Withdraw all</button>');
    expect(offered).toContain('These actions prepare the workflow only.');
    const earnOnly = renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [earn()])} prepareLending={prepareLending}/>);
    for (const label of ['Add supply', 'Withdraw', 'Withdraw all']) expect(earnOnly, label).toContain(`>${label}</button>`);
    for (const label of ['Borrow', 'Repay']) expect(earnOnly, label).not.toContain(`>${label}</button>`);
    const readOnly = renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino({ manageable: false, readOnly: 'ELEVATION_GROUP',
      identifiers: [{ kind: 'OBLIGATION', value: OBLIGATION }, { kind: 'ELEVATION_GROUP', value: '1' }] })])} prepareLending={prepareLending}/>);
    expect(readOnly).toContain('Read-only: this obligation uses an elevation group');
    expect(readOnly).toContain('Elevation group');
    expect(readOnly).not.toContain('</button>');
    expect(prepareLending).not.toHaveBeenCalled();
  });

  it('partial coverage and unreadable protocols are stated with their closed reference; "No positions found" only for a complete scan', () => {
    const vanilla = renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [], { status: 'PARTIAL',
      notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }] })}/>);
    expect(vanilla).toContain('Only the standard Kamino Lend obligations (ids 0–3) could be checked');
    expect(vanilla).not.toContain('No positions found');
    const vaults = renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [earn()], { status: 'PARTIAL',
      notices: [{ code: 'JUPITER_LEND_RPC_INVALID', position: null }] })}/>);
    expect(vaults).toContain('Jupiter Lend Borrow vault positions could not be discovered (reference JUPITER_LEND_RPC_INVALID).');
    const down = renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [], { status: 'UNAVAILABLE', provenance: null,
      notices: [{ code: 'SOLANA_LENDING_READ_TIMEOUT', position: null }] })}/>);
    expect(down).toContain('Positions could not be read (reference SOLANA_LENDING_READ_TIMEOUT).');
    expect(down).toContain('Position data temporarily unavailable.');
    const skipped = renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino()], { status: 'PARTIAL',
      notices: [{ code: 'KAMINO_LEND_RESERVE_UNREADABLE', position: OBLIGATION }, { code: 'SOLANA_LENDING_RATES_UNAVAILABLE', position: null }] })}/>);
    expect(skipped).toContain('uses a reserve that could not be read');
    expect(skipped).toContain('Current rates could not be read; they are shown as unavailable.');
    expect(renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [])}/>)).toContain('No positions found in this scan.');
  });

  // Final UX review UX-m7: Kamino farm incentives are not read (BUILD §7), so a Kamino position says its rates exclude them, as the card does.
  it('a Kamino Lend position says protocol incentives are not included; Jupiter Lend positions do not claim it', () => {
    const note = 'Protocol incentives are not included in these figures.';
    expect(renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino()])}/>)).toContain(note);
    expect(renderToStaticMarkup(<PositionResults scans={lendingScan('Jupiter Lend', [vault(), earn()])}/>)).not.toContain(note);
  });
  // Final UX review UX-M2 and UX-m8: Repay all / Withdraw all show the exact amount they author in the reader's separators (Portuguese reads "2.125 SOL"
  // as 2125); the action toggles name the form they open; an invalid amount marks its field and is described by its message.
  it('Repay all / Withdraw all show the exact authorized amount, localized (PT: 2,125 SOL), never the canonical decimal', () => {
    const owed = vault({ borrowed: [amount({ marketId: 'jupiter-lend-vault-1', symbol: 'USDC', mint: USDC, decimals: 6, units: '1234500000', repayAllUnits: '1234567891' })] });
    const repayAll = lendingPositionTargets(owed).find(target => target.action === 'REPAY_ALL')!;
    expect(repayAll.amount).toBe('1234.567891');
    expect(lendingTargetAmountText(repayAll, 'EN')).toBe('1,234.567891');
    expect(lendingTargetAmountText(repayAll, 'PT')).toBe('1.234,567891');
    const held = earn({ supplied: [amount({ marketId: 'jupiter-lend-earn-sol', symbol: 'SOL', mint: WSOL, decimals: 9, units: '2125000000', aprBps: 510 })] });
    const withdrawAll = lendingPositionTargets(held).find(target => target.action === 'WITHDRAW_ALL')!;
    const form = (language: 'EN' | 'PT', target = withdrawAll, action: 'WITHDRAW_ALL' | 'REPAY_ALL' = 'WITHDRAW_ALL') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}>
      <LendingActionForm id="form-1" action={action} targets={[target]} target={target} typed="" error={null} onMarket={vi.fn()} onTyped={vi.fn()} onSubmit={vi.fn()}/></LocaleProvider>);
    expect(form('PT')).toContain('Retira tudo o que esta posição mantém: cerca de 2,125 SOL esperados.');
    expect(form('PT')).not.toContain('2.125 SOL');
    expect(form('EN')).toContain('Withdraws everything this position holds: about 2.125 SOL expected.');
    expect(form('PT', repayAll, 'REPAY_ALL')).toContain('Paga a dívida inteira. Gasta no máximo 1.234,567891 USDC, o máximo que você autoriza');
    expect(form('EN', repayAll, 'REPAY_ALL')).toContain('Spends at most 1,234.567891 USDC, the maximum you authorize');
  });
  it('an invalid typed amount marks its field and is described by the message; the form carries the id its toggle controls', () => {
    const repay = lendingPositionTargets(kamino()).find(target => target.action === 'REPAY')!;
    const shown = renderToStaticMarkup(<LendingActionForm id="form-2" action="REPAY" targets={[repay]} target={repay} typed="abc" error="AMOUNT" onMarket={vi.fn()}
      onTyped={vi.fn()} onSubmit={vi.fn()}/>);
    expect(shown).toContain('<form id="form-2"');
    expect(shown).toMatch(/<input[^>]*aria-invalid="true"[^>]*aria-describedby="form-2-error"/);
    expect(shown).toContain('<p id="form-2-error" role="alert">Enter a valid amount greater than 0.</p>');
    const clean = renderToStaticMarkup(<LendingActionForm id="form-2" action="REPAY" targets={[repay]} target={repay} typed="1" error={null} onMarket={vi.fn()}
      onTyped={vi.fn()} onSubmit={vi.fn()}/>);
    expect(clean).not.toContain('aria-invalid'); expect(clean).not.toContain('role="alert"');
    // The toggles are rendered collapsed (no form yet): aria-controls appears only with the form it names.
    expect(renderToStaticMarkup(<PositionResults scans={lendingScan('Kamino Lend', [kamino()])} prepareLending={prepareLending}/>)).not.toContain('aria-controls');
  });

  it('the coverage is one short title (V2 UX cleanup 001: no explanatory list), and the only health factor the component reads is the Aave scan\'s own', () => {
    const source = readFileSync(new URL('./defi-positions.tsx', import.meta.url), 'utf8');
    expect(source).toContain("{t('Position coverage')}");
    expect(source).not.toContain('Position scan coverage');
    expect(source).not.toContain('Kamino Lend covers the wallet’s obligations');
    expect(source.match(/healthFactor/g)).toEqual(['healthFactor']);
    expect(source).toContain('scan.risk.healthFactor');
  });
});

describe('a scan slot held by another read', () => {
  const wallet = { namespace: 'eip155' as const, address: '0x' + '1'.repeat(40) }, answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('is waited for, in bounded steps, and is unavailable only when it stays busy; every other refusal is one at once', async () => {
    vi.useFakeTimers(); let busy = 2; const fetcher = vi.fn(async () => busy-- > 0 ? answer(429, { ok: false, code: 'POSITION_SCAN_BUSY' }) : answer(200, { ok: true, value: ['scan'] })); vi.stubGlobal('fetch', fetcher);
    const first = read(new AbortController().signal, wallet); await vi.advanceTimersByTimeAsync(2_900); expect(fetcher).toHaveBeenCalledTimes(2); await vi.advanceTimersByTimeAsync(200); expect(await first).toEqual(['scan']); expect(fetcher).toHaveBeenCalledTimes(3);
    busy = Infinity; fetcher.mockClear(); const never = expect(read(new AbortController().signal, wallet)).rejects.toThrow('POSITION_SCAN_UNAVAILABLE'); await vi.advanceTimersByTimeAsync(60_000); await never; expect(fetcher).toHaveBeenCalledTimes(7);
    fetcher.mockImplementation(async () => answer(503, { ok: false, code: 'POSITION_SCAN_UNAVAILABLE' })); fetcher.mockClear(); await expect(read(new AbortController().signal, wallet)).rejects.toThrow('POSITION_SCAN_UNAVAILABLE'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('is no longer waited for once the page asks about another wallet', async () => {
    vi.useFakeTimers(); const fetcher = vi.fn(async () => answer(429, { ok: false })), control = new AbortController(); vi.stubGlobal('fetch', fetcher);
    const left = expect(read(control.signal, wallet)).rejects.toThrow('Aborted'); await vi.advanceTimersByTimeAsync(500); control.abort(); await left; await vi.advanceTimersByTimeAsync(60_000); expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
