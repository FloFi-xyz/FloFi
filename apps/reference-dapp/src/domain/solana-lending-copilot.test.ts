// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compareSolanaLendingMarkets, solanaLendingFullRepayCeiling, type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { setActiveNetworkScope } from './network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';
import { canonicalStrategy, canonicalWorkflow } from '../channels/core/strategy';
import { solanaLendingDetails, solanaLendingMarketOption } from './solana-lending-authoring';
import { lendingLocalTurn, lendingQueryKey, type CopilotLendingFacts, type CopilotLendingRead, type LendingComparison, type LendingPositionsRead } from './solana-lending-copilot';
import { formatTokenAmount } from './jupiter-authoring';
import { parseLocalCommand, type Command } from './commands';
import { contextCard, operationalState } from './intelligence/operational-state';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §9: the eight Copilot requests in English and Portuguese, with a scripted model and MOCKED read-only
 * lending facts (the web chat reads them through the shared server reads; here a closed in-memory reader). Nothing is signed, sent or read live.
 * The model only classifies; protocol, market, position and every amount come from the person's words or FloFi's verified facts.
 */
beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));

const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH', VAULT_POSITION = '92yJ8DJi8fbWhAjeK39QZWR1skhE39MzE4etRiWMzntw';
const asset = (symbol: string) => SOLANA_LENDING_ASSETS.find(item => item.symbol === symbol)!;
const token = (symbol: string, amount: string) => ({ mint: asset(symbol).mint, symbol, decimals: asset(symbol).decimals, amount });
const reserve = (marketId: string) => solanaLendingMarketOption(marketId, 'supply')!.market;
const kamino = (deposits: readonly [string, string][], borrows: readonly [string, string][], manageable = true) => ({ protocol: 'kamino-lend' as const, marketId: null, manageable,
  view: { model: 'KAMINO_OBLIGATION' as const, obligation: OBLIGATION, exists: true, elevationGroup: 0, ltvBps: 3210, maxLtvBps: 7500, liquidationLtvBps: 8000, slot: 470_000_000,
    deposits: deposits.map(([symbol, amount]) => ({ ...token(symbol, amount), reserve: reserve(`kamino-main-${symbol.toLowerCase()}`) })),
    borrows: borrows.map(([symbol, amount]) => ({ ...token(symbol, amount), reserve: reserve(`kamino-main-${symbol.toLowerCase()}`) })) } });
const vault = (collateral: string, debt: string) => ({ protocol: 'jupiter-lend' as const, marketId: 'jupiter-lend-vault-1', manageable: true,
  view: { model: 'JUPITER_VAULT' as const, vaultId: 1, position: VAULT_POSITION, nftId: 7, exists: true, collateral: token('SOL', collateral), debt: token('USDC', debt),
    debtRatioBps: 2500, collateralFactorBps: 7500, liquidationThresholdBps: 8000, slot: 470_000_001 } });
const positions = (list: readonly LendingPositionsRead['positions'][number][], notices: LendingPositionsRead['notices'] = []): LendingPositionsRead =>
  ({ positions: list, notices, complete: notices.length === 0, provenance: { 'kamino-lend': 'MOCKED', 'jupiter-lend': 'MOCKED' }, observedAt: { 'kamino-lend': '2026-11-29T11:59:50.000Z' } });

/** Two pinned markets read MOCKED at slot 470M, compared by the compiler's own deterministic rule. */
const NOW = Date.parse('2026-11-29T12:00:00.000Z');
function view(marketId: string, fields: Partial<SolanaLendingMarketView>): SolanaLendingMarketView {
  const option = solanaLendingMarketOption(marketId, 'supply') ?? solanaLendingMarketOption(marketId, 'borrow')!;
  return { protocol: option.protocol, providerLabel: option.providerLabel as never, product: option.product, marketId, market: option.market, label: option.label, status: 'ACTIVE',
    asset: token(option.asset.symbol, '0'), debt: option.debt ? token(option.debt.symbol, '0') : null, operations: option.product === 'JUPITER_EARN' ? ['supply', 'withdraw'] : ['supply', 'borrow', 'repay', 'withdraw'],
    supplyAprBps: null, borrowAprBps: null, rewardsAprBps: null, incentives: option.protocol === 'kamino-lend' ? 'NOT_INCLUDED' : 'NONE', utilizationBps: 8000, totalSupply: '1000000000000',
    totalBorrow: '800000000000', availableLiquidity: '200000000000', depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: option.collateralEligible ? 7500 : null,
    liquidationThresholdBps: option.collateralEligible ? 8000 : null, liquidationMaxLimitBps: null, borrowFactorPct: null, liquidationPenaltyBps: null, collateralEligible: option.collateralEligible,
    price: null, priceQuote: null, slot: 470_000_000, observedAt: new Date(NOW - 12_000).toISOString(), provenance: 'PUBLIC_READ_ONLY', notes: [], ...fields };
}
const MARKETS: SolanaLendingMarketsRead = { markets: [view('kamino-main-usdc', { supplyAprBps: 512, borrowAprBps: 710 }), view('jupiter-lend-earn-usdc', { supplyAprBps: 455, rewardsAprBps: 120, incentives: 'INCLUDED_SEPARATELY' }),
  view('jupiter-lend-vault-1', { borrowAprBps: 640, asset: token('SOL', '0'), debt: token('USDC', '0') }), view('kamino-main-usdt', { borrowAprBps: 690 }),
  view('jupiter-lend-vault-2', { borrowAprBps: 600, asset: token('SOL', '0'), debt: token('USDT', '0') })], unavailable: [] };
const compare = (query: { operation: 'supply' | 'borrow'; mint: string; collateralMint?: string }, markets = MARKETS) => JSON.parse(JSON.stringify(compareSolanaLendingMarkets(markets,
  { ...query, now: NOW }), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)) as LendingComparison;

/** The web chat's read path, closed: positions for the connected owner, comparisons from the MOCKED markets above. */
function reader(read: LendingPositionsRead | { unavailable: string } = positions([]), markets = MARKETS) {
  return (request: CopilotLendingRead): CopilotLendingFacts => request.kind === 'POSITIONS' ? { owner: OWNER, positions: read }
    : { owner: OWNER, comparisons: request.queries.map(query => ({ key: lendingQueryKey(query), comparison: compare(query, markets) })) };
}
function session(read?: LendingPositionsRead | { unavailable: string }, markets = MARKETS, owner: string | null = OWNER) {
  const s = new CopilotSession([], null);
  s.walletChainId = null;
  s.verified = { orcaPrice: null, solanaOwner: owner, orcaPositions: null, remaining: [] };
  s.lendingReader = reader(read, markets);
  return s;
}
const lend = (type: string, fields: Record<string, unknown>) => act.lending(type, { protocol: null, network: null, ...fields });
type CryptoInput = { selection: { action: string; protocol: string; market: string; from: string }; amount: string; amountMode?: string; position?: string };
const lendingInput = (command: Command | undefined) => (command as Extract<Command, { type: 'ADD_CRYPTO_ACTION' }>).input as unknown as CryptoInput;
const stepsOf = (command: Command | undefined) => (command as Extract<Command, { type: 'ADD_SEQUENCE' }>).steps.map(lendingInput);
const FORBIDDEN = /\b(?:safe|guaranteed?|seguro|garantid[oa])\b/i;

describe('BUILD §9 (1) "Supply 100 USDC on Kamino": the protocol the person names', () => {
  it('is an exact command, and the Copilot authors the same card command (EN and PT), never Aave', () => {
    const exact = session();
    expect(exact.say('Supply 100 USDC on Kamino')).toBeNull();
    expect(lendingInput(exact.pending!.command)).toMatchObject({ selection: { action: 'supply', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, amount: '100' });
    for (const [text, language] of [['Please supply 100 USDC on Kamino', 'EN'], ['Quero fornecer 100 USDC na Kamino', 'PT']] as const) {
      const s = session();
      // Adversarial: the model says Aave on Base; the person's words name Kamino and no EVM network.
      const reply = s.say(text, intent.action(lend('SUPPLY', { protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: '100' }), language));
      expect(reply, reply?.text).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 100 USDC to Kamino Lend market kamino-main-usdc on Solana' });
      expect(lendingInput(reply!.command)).toMatchObject({ selection: { protocol: 'kamino-lend', market: 'kamino-main-usdc' }, amount: '100' });
      expect(exact.pending!.command).toEqual({ ...reply!.command, baseRevision: exact.pending!.command.baseRevision });
      const canonical = canonicalStrategy(reply!.command!);
      expect(canonical).toMatchObject({ ok: true, spec: { action: 'supply', network: 'solana', protocol: 'kamino', market: 'kamino-main-usdc', asset: 'USDC', amount: '100' }, intendedWallet: null });
    }
  });
  it('never changes the protocol the person wrote, and refuses the combinations FloFi does not offer', () => {
    const jup = session().say('Please supply 100 USDC on Jupiter Lend', intent.action(lend('SUPPLY', { protocol: 'KAMINO_LEND', asset: 'USDC', amount: '100' })));
    expect(jup).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 100 USDC to Jupiter Lend market jupiter-lend-earn-usdc on Solana' });
    expect(session().say('Please supply 10 USDC to Kamino on Base', intent.action(lend('SUPPLY', { protocol: 'KAMINO_LEND', network: 'BASE', asset: 'USDC', amount: '10' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Kamino Lend and Jupiter Lend are on Solana only') });
    expect(session().say('Please supply 10 USDC to Aave on Solana', intent.action(lend('SUPPLY', { protocol: 'AAVE_V3', network: 'SOLANA', asset: 'USDC', amount: '10' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Aave V3 is not on Solana') });
    expect(session().say('Please supply 10 JitoSOL to Kamino', intent.action(lend('SUPPLY', { protocol: 'KAMINO_LEND', asset: 'JitoSOL', amount: '10' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('On Solana they lend SOL, USDC and USDT') });
    const pick = session().say('Please supply 10 USDC on Solana', intent.action(lend('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '10' })));
    expect(pick).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    expect(pick!.text).toContain('FloFi does not choose for you');
  });
});

describe('BUILD §9 (2) "Deposit SOL as collateral and borrow USDC on Jupiter Lend": one vault, one position', () => {
  it.each([
    ['Deposit 1 SOL as collateral and borrow 50 USDC on Jupiter Lend', 'EN'],
    ['Deposite 1 SOL como colateral e pegue emprestado 50 USDC na Jupiter Lend', 'PT'],
  ] as const)('%s', (text, language) => {
    const s = session();
    const reply = s.say(text, intent.composition([lend('SUPPLY', { protocol: 'JUPITER_LEND', asset: 'SOL', amount: '1' }),
      lend('BORROW', { protocol: 'JUPITER_LEND', asset: 'USDC', amount: '50' })], language));
    expect(reply, reply?.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
    const [supply, borrow] = stepsOf(reply!.command);
    expect(supply).toMatchObject({ selection: { action: 'supply', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1', from: 'SOL' }, amount: '1' });
    expect(borrow).toMatchObject({ selection: { action: 'borrow', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1', from: 'USDC' }, amount: '50' });
    // Both bind the owner's one position in the vault (the supply creates it when there is none): never an Earn deposit, never a second vault.
    expect(supply!.position).toBeUndefined(); expect(borrow!.position).toBeUndefined();
    expect(canonicalWorkflow([reply!.command!])).toMatchObject({ ok: true, stepCount: 2, intendedWallet: null });
  });
  it('asks for the amounts it was not given, never guessing them', () => {
    const reply = session().say('Deposit SOL as collateral and borrow USDC on Jupiter Lend', intent.composition([lend('SUPPLY', { protocol: 'JUPITER_LEND', asset: 'SOL' }),
      lend('BORROW', { protocol: 'JUPITER_LEND', asset: 'USDC' })]));
    expect(reply?.kind).toBe('CLARIFICATION');
    expect(reply!.text).toMatch(/How much SOL/);
  });
});

describe('BUILD §9 (3) and (4): deterministic comparisons, never "safe", never a choice', () => {
  it('its numbers replace those of a list of yield markets shown before it: "the second" is the second of this one', () => {
    const older = { ids: ['solana-lending:jupiter-lend-earn-usdt', 'solana-lending:kamino-main-sol', 'solana-lending:kamino-main-usdt'], ask: 'DISCOVER' as const, scope: {} };
    const s = session(); s.yieldReader = () => 'YIELD_DATA_UNAVAILABLE'; s.state = { ...s.state, yields: older }; const reply = s.say('Compare Kamino and Jupiter Lend for depositing USDC')!;
    expect(reply.text).toMatch(/^2\. Jupiter Lend Earn · USDC/m); expect(reply.yields).toEqual({ ids: ['solana-lending:kamino-main-usdc', 'solana-lending:jupiter-lend-earn-usdc'], ask: 'COMPARE', scope: { assets: ['USDC'], networks: ['solana'] }, last: true }); expect(s.state.yields).toEqual(reply.yields);
    // A comparison to borrow numbers markets nobody deposits in by that number: the older list is over all the same.
    const b = session(); b.yieldReader = () => 'YIELD_DATA_UNAVAILABLE'; b.state = { ...b.state, yields: older }; b.say('Compare Kamino and Jupiter Lend for borrowing USDC against SOL'); expect(b.state.yields?.ids).toEqual([]);
  });
  it.each([['Compare Kamino and Jupiter Lend for depositing USDC', 'EN'], ['Compare a Kamino e a Jupiter Lend para depositar USDC', 'PT']] as const)('%s', (text, language) => {
    const s = session();
    s.interfaceLanguage = language;
    const reply = s.say(text)!;
    expect(s.lendingRequests).toEqual([{ kind: 'COMPARE', queries: [{ operation: 'supply', mint: asset('USDC').mint }] }]);
    expect(reply.kind).toBe('ANSWER');
    const lines = reply.text.split('\n');
    if (language === 'EN') {
      expect(lines[0]).toBe('Supplying USDC on Solana, ranked by the highest base supply APR:');
      // Kamino 5.12% base ranks first; Jupiter Lend Earn's 1.20% incentives are listed separately and never lift its 4.55% base above it.
      expect(lines[1]).toMatch(/^1\. Kamino Main Market · USDC \(Kamino Lend\) · base supply APR 5\.12% \(APY 5\.25%, derived\) · incentives not included/);
      expect(lines[2]).toMatch(/^2\. Jupiter Lend Earn · USDC \(Jupiter Lend\) · base supply APR 4\.55% \(APY \d\.\d\d%, derived\) · incentives 1\.20% APR, listed separately/);
      expect(reply.text).toContain('slot 470000000, 12 s old');
      expect(reply.text).toContain('A Jupiter Lend Earn deposit is never collateral for a loan');
      expect(reply.text).toContain('not a promise of returns');
      expect(reply.text).toContain('FloFi does not choose for you');
    } else {
      expect(lines[0]).toBe('Depósito de USDC na Solana, ordenado pelo maior APR base de depósito:');
      expect(reply.text).toContain('APR base de depósito 5,12% (APY 5,25%, derivado)');
      expect(reply.text).toContain('não uma promessa de rendimento');
    }
    expect(reply.text).not.toMatch(FORBIDDEN);
    expect(s.pending).toBeNull();
  });
  it('says which protocol is unavailable instead of comparing invented data', () => {
    const s = session(undefined, { markets: MARKETS.markets.filter(market => market.protocol === 'kamino-lend'), unavailable: [{ protocol: 'jupiter-lend', reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] });
    const reply = s.say('Compare Kamino and Jupiter Lend for depositing USDC')!;
    expect(reply.text).toContain('Jupiter Lend data is unavailable right now (JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED); it is not compared.');
    expect(reply.text).not.toContain('Jupiter Lend Earn · USDC (Jupiter Lend)');
    // MOCKED data (the loopback harness) is labelled and never ranked as a chain read.
    const mocked = session(undefined, { markets: [view('kamino-main-usdc', { supplyAprBps: 512, provenance: 'MOCKED' })], unavailable: [] });
    expect(mocked.say('Compare Kamino and Jupiter Lend for depositing USDC')!.text).toMatch(/Not ranked: Kamino Main Market · USDC .*MOCKED data — not read from the chain\./);
    // A stale market is listed, not ranked.
    const stale = session(undefined, { markets: [view('kamino-main-usdc', { supplyAprBps: 512, observedAt: new Date(NOW - 600_000).toISOString() })], unavailable: [] });
    expect(stale.say('Compare Kamino and Jupiter Lend for depositing USDC')!.text).toMatch(/Not ranked: Kamino Main Market · USDC .* — data too old to rank\./);
    // A surface that cannot read says so (a channel), and nothing is estimated.
    const channel = new CopilotSession([], null);
    expect(channel.say('Compare Kamino and Jupiter Lend for depositing USDC')!.text).toContain('FloFi cannot read Kamino Lend or Jupiter Lend data here');
  });
  it.each([['Which protocol has the lowest borrowing rate for my SOL collateral?', 'EN'], ['Qual protocolo tem a menor taxa de empréstimo para meu colateral de SOL?', 'PT']] as const)(
    '%s', (text, language) => {
      const s = session();
      s.interfaceLanguage = language;
      const reply = s.say(text)!;
      expect(s.lendingRequests[0]).toEqual({ kind: 'COMPARE', queries: [{ operation: 'borrow', mint: asset('USDC').mint, collateralMint: asset('SOL').mint },
        { operation: 'borrow', mint: asset('USDT').mint, collateralMint: asset('SOL').mint }] });
      if (language === 'EN') {
        expect(reply.text).toContain('Borrowing USDC against SOL collateral on Solana, ranked by the lowest base borrow APR:');
        // Lowest base borrow APR first: the Jupiter Lend vault (6.40%) before Kamino (7.10%); its LTV limits are shown in each protocol's terms.
        expect(reply.text).toMatch(/1\. Jupiter Lend Borrow · SOL\/USDC \(Jupiter Lend\) · base borrow APR 6\.40%/);
        expect(reply.text).toMatch(/2\. Kamino Main Market · USDC \(Kamino Lend\) · base borrow APR 7\.10%/);
        expect(reply.text).toContain('Borrowing USDT against SOL collateral on Solana');
        expect(reply.text).toContain('a Jupiter Lend vault is isolated (one collateral, one debt)');
      } else expect(reply.text).toContain('Empréstimo de USDC com garantia em SOL na Solana, ordenado pelo menor APR base de empréstimo:');
      expect(reply.text).not.toMatch(FORBIDDEN);
    });
});

describe('BUILD §9 (5) "Repay half of my Kamino loan": exactly half of the debt read, rounded down', () => {
  it.each([['Repay half of my Kamino loan', 'EN'], ['Pague metade do meu empréstimo na Kamino', 'PT']] as const)('%s', (text, language) => {
    const s = session(positions([kamino([['SOL', '3000000000']], [['USDC', '100000001']])]));
    const reply = s.say(text, intent.action(lend('REPAY', { protocol: 'KAMINO_LEND' }), language));
    expect(s.lendingRequests).toEqual([{ kind: 'POSITIONS' }]);
    expect(reply, reply?.text).toMatchObject({ kind: 'PROPOSAL', sentence: `repay 50 USDC to Kamino Lend market kamino-main-usdc on Solana position ${OBLIGATION}` });
    expect(lendingInput(reply!.command)).toMatchObject({ amount: '50', position: OBLIGATION, selection: { market: 'kamino-main-usdc' } });
    expect(lendingInput(reply!.command).amountMode).toBeUndefined();
  });
  it('asks which debt when there are several, and its button settles that one', () => {
    const s = session(positions([kamino([['SOL', '3000000000']], [['USDC', '100000000'], ['USDT', '40000000']])]));
    const asked = s.say('Repay half of my Kamino loan', intent.action(lend('REPAY', { protocol: 'KAMINO_LEND' })))!;
    expect(asked.kind).toBe('CLARIFICATION');
    expect(asked.options).toEqual(['100 USDC owed on Kamino Main Market · USDC (Kamino Lend)', '40 USDT owed on Kamino Main Market · USDT (Kamino Lend)']);
    const picked = s.say(asked.options[1]!)!;
    expect(picked, picked.text).toMatchObject({ kind: 'PROPOSAL', sentence: `repay 20 USDT to Kamino Lend market kamino-main-usdt on Solana position ${OBLIGATION}` });
  });
  it('without a readable position, asks for the exact amount instead of estimating', () => {
    expect(session({ unavailable: 'KAMINO_LEND_SERVICE_UNAVAILABLE' }).say('Repay half of my Kamino loan', intent.action(lend('REPAY', { protocol: 'KAMINO_LEND' })))!.text)
      .toContain('FloFi could not read your lending position here. Tell me the exact amount.');
    expect(session(undefined, MARKETS, null).say('Repay half of my Kamino loan', intent.action(lend('REPAY', { protocol: 'KAMINO_LEND' })))!.text)
      .toContain('Connect your Solana wallet so FloFi can read your position');
  });
});

describe('BUILD §9 (6) "Repay my Jupiter Lend debt and withdraw my collateral": FULL repay with FloFi\'s ceiling, then FULL withdraw, one vault position', () => {
  it.each([['Repay my Jupiter Lend debt and withdraw my collateral', 'EN'], ['Pague minha dívida na Jupiter Lend e retire meu colateral', 'PT']] as const)('%s', (text, language) => {
    const s = session(positions([vault('2000000000', '100000000')]));
    const reply = s.say(text, intent.composition([lend('REPAY', { protocol: 'JUPITER_LEND' }), lend('WITHDRAW', { protocol: 'JUPITER_LEND' })], language));
    expect(reply, reply?.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
    const [repay, withdraw] = stepsOf(reply!.command);
    const ceiling = formatTokenAmount(solanaLendingFullRepayCeiling('jupiter-lend', 100_000_000n).toString(), 6);
    expect(repay).toMatchObject({ selection: { action: 'repay', market: 'jupiter-lend-vault-1', from: 'USDC' }, amount: ceiling, amountMode: 'FULL', position: VAULT_POSITION });
    expect(withdraw).toMatchObject({ selection: { action: 'withdraw', market: 'jupiter-lend-vault-1', from: 'SOL' }, amount: '2', amountMode: 'FULL', position: VAULT_POSITION });
    // The ceiling is the most the wallet spends (never the amount repaid); FloFi says any debt left is reported after it lands.
    expect(reply!.notes.join(' ')).toMatch(language === 'EN' ? /you authorize at most .* USDC .*Whether any debt is left is reported after it lands/ : /você autoriza no máximo/);
    expect(BigInt(ceiling.replace('.', '').padEnd(1, '0'))).toBeGreaterThan(0n);
    expect(canonicalWorkflow([reply!.command!])).toMatchObject({ ok: true, stepCount: 2 });
  });
});

describe('BUILD §9 (7) "Borrow USDC against my SOL and swap the borrowed USDC": the existing collateral position decides, or FloFi asks', () => {
  it('uses the one SOL collateral position (named in a note) and asks for what is missing', () => {
    const s = session(positions([kamino([['SOL', '3000000000']], [])]));
    const reply = s.say('Borrow USDC against my SOL and swap the borrowed USDC', intent.composition([lend('BORROW', { asset: 'USDC' }),
      act.swap({ network: 'SOLANA', inputAsset: 'USDC' })]))!;
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.text).toContain('How much USDC should this borrow on Kamino Lend use?');
    expect(reply.text).toContain('Using your existing SOL collateral position: Kamino Main Market · USDC (Kamino Lend), the only one FloFi found.');
  });
  it('asks which position when the owner holds SOL collateral on both protocols (never picks silently)', () => {
    const s = session(positions([kamino([['SOL', '3000000000']], []), vault('2000000000', '0')]));
    const reply = s.say('Borrow 50 USDC against my SOL and swap the borrowed USDC to SOL', intent.composition([lend('BORROW', { asset: 'USDC', amount: '50' }),
      act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL' })]))!;
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.options).toEqual(['Kamino Main Market · USDC (Kamino Lend)', 'Jupiter Lend Borrow · SOL/USDC (Jupiter Lend)']);
    const picked = s.say('Jupiter Lend Borrow · SOL/USDC (Jupiter Lend)')!;
    // The borrow now names the vault and the position; the swap spends exactly the borrowed USDC (capped by the borrow): one exact proposal.
    expect(picked, picked.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
    expect(stepsOf(picked.command)[0]).toMatchObject({ selection: { market: 'jupiter-lend-vault-1' }, position: VAULT_POSITION, amount: '50' });
    expect(picked.notes).toEqual(expect.arrayContaining(['The later step spends what the earlier step actually delivers, up to its cap, and runs only after the earlier step settled.',
      'Its cap is the amount you borrow: a borrow delivers exactly that amount to your wallet.']));
  });
});

describe('BUILD §9 (8) "Show my lending positions on Solana": protocol-native, partial coverage said', () => {
  it.each([['Show my lending positions on Solana', 'EN'], ['Mostre minhas posições de empréstimo na Solana', 'PT']] as const)('%s', (text, language) => {
    const s = session(positions([kamino([['SOL', '3000000000']], [['USDC', '100000000']]), vault('2000000000', '100000000')],
      [{ protocol: 'kamino-lend', reason: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }]));
    s.interfaceLanguage = language;
    const reply = s.say(text)!;
    expect(s.lendingRequests).toEqual([{ kind: 'POSITIONS' }]);
    expect(reply.kind).toBe('ANSWER');
    if (language === 'EN') {
      expect(reply.text).toContain('Kamino Lend obligation CtV2…9yvH: supplied 3 SOL; borrowed 100 USDC; LTV 32.10% (max LTV 75.00%, liquidation LTV 80.00%)');
      expect(reply.text).toContain('Jupiter Lend Borrow · SOL/USDC position #7: collateral 2 SOL; debt 100 USDC; debt ratio 25.00% (max LTV 75.00%, liquidation threshold 80.00%)');
      expect(reply.text).toContain('Kamino Lend: only Main Market obligations FloFi can manage were searched; other obligations may exist.');
      expect(reply.text).toContain('MOCKED data (loopback harness), not a mainnet read.');
      expect(reply.text).toContain('Kamino Lend read at 2026-11-29T11:59:50.000Z.');
      expect(reply.text).toContain('FloFi shows no Aave-style health factor for them');
    } else expect(reply.text).toContain('Suas posições de empréstimo na Solana (carteira conectada):');
    expect(reply.text).not.toMatch(/health factor\s+\d/i);
  });
  it('asks to connect a Solana wallet, and says when nothing was found', () => {
    expect(session(undefined, MARKETS, null).say('Show my lending positions on Solana')!.text).toBe('Connect your Solana wallet to read your Kamino Lend and Jupiter Lend positions.');
    expect(session(positions([])).say('Show my lending positions on Solana')!.text).toContain('No Kamino Lend or Jupiter Lend positions were found for your connected Solana wallet.');
  });
});

describe('Unsupported lending requests are refused with the valid alternatives', () => {
  it.each([
    ['Use leverage on Kamino to multiply my SOL', 'FloFi does not offer leveraged lending'],
    ['Move my Kamino loan to Jupiter Lend', 'FloFi does not move or refinance a position between lending protocols'],
    ['Supply 10 USDC to Kamino every week', 'Lending on Kamino Lend and Jupiter Lend is not automated in FloFi'],
    ['Migre meu empréstimo da Kamino para a Jupiter Lend', 'A FloFi não move nem refinancia'],
  ])('%s', (text, expected) => {
    const s = session();
    if (/^Migre/.test(text)) s.interfaceLanguage = 'PT';
    expect(s.say(text)).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining(expected) });
    expect(s.pending).toBeNull();
  });
  it('local readings stay narrow: an authoring request with an amount is never a comparison', () => {
    expect(lendingLocalTurn('Supply 100 USDC to the best of Kamino and Jupiter Lend')).toBeNull();
    expect(lendingLocalTurn('What is the APY on Aave?')).toBeNull();
    expect(lendingLocalTurn('compare swap routes on Base')).toBeNull();
  });
  it('a Copilot proposal is the same canonical Solana lending strategy channels, MCP and the Developer API compose', () => {
    const reply = session().say('Please borrow 50 USDC from Jupiter Lend', intent.action(lend('BORROW', { protocol: 'JUPITER_LEND', asset: 'USDC', amount: '50' })));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', sentence: 'borrow 50 USDC from Jupiter Lend market jupiter-lend-vault-1 on Solana' });
    const canonical = canonicalStrategy(reply!.command!);
    expect(canonical).toMatchObject({ ok: true, intendedWallet: null,
      spec: { action: 'borrow', network: 'solana', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1', asset: 'USDC', amount: '50', position: 'DEFAULT' } });
    const lent = canonical.ok ? canonical.steps.map(step => step.detail).find(detail => detail.type === 'SOLANA_LENDING') : undefined;
    expect(lent).toMatchObject({ type: 'SOLANA_LENDING', operation: 'BORROW', details: { protocol: 'jupiter-lend', marketId: 'jupiter-lend-vault-1' } });
  });
});

describe('BUILD §9: a GOAL that names Kamino Lend or Jupiter Lend plans that protocol\'s Solana step, never Aave V3', () => {
  it.each([['Supply my USDC on Kamino', 'EN', 'How much USDC should this supply on Kamino Lend use?'],
    ['Quero aplicar meu USDC na Kamino', 'PT', 'Quanto USDC este supply na Kamino Lend deve usar?']] as const)('%s', (text, language, question) => {
    const s = session();
    s.interfaceLanguage = language;
    // Adversarial model: it reads a goal and puts the supply on Base; the person named Kamino and no network.
    const asked = s.say(text, intent.goal({ asset: 'USDC' }, { use: 'SUPPLY', network: 'BASE' }, {}, language))!;
    expect(asked, asked.text).toMatchObject({ kind: 'CLARIFICATION' });
    expect(asked.text).toContain(question);
    expect(asked.text).not.toMatch(/Aave/);
    const reply = s.say('100')!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 100 USDC to Kamino Lend market kamino-main-usdc on Solana' });
    expect(lendingInput(reply.command)).toMatchObject({ selection: { action: 'supply', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, amount: '100' });
  });
  it('with the amount it is the same proposal a typed request makes; the protocol and its markets are never changed', () => {
    const typed = session().say('Please supply 25 USDC on Jupiter Lend', intent.action(lend('SUPPLY', { protocol: 'JUPITER_LEND', asset: 'USDC', amount: '25' })))!;
    const goal = session().say('I want to put 25 USDC to work on Jupiter Lend', intent.goal({ asset: 'USDC', amount: '25' }, { use: 'SUPPLY' }))!;
    expect(goal, goal.text).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 25 USDC to Jupiter Lend market jupiter-lend-earn-usdc on Solana' });
    expect(goal.command).toEqual(typed.command);
    // Jupiter Lend has three SOL markets (Earn and two Borrow vaults): FloFi asks with each market's button instead of picking one.
    const asking = session(), sol = asking.say('I want to supply 2 SOL on Jupiter Lend', intent.goal({ asset: 'SOL', amount: '2' }, { use: 'SUPPLY' }))!;
    expect(sol).toMatchObject({ kind: 'CLARIFICATION', options: ['Jupiter Lend Earn · SOL', 'Jupiter Lend Borrow · SOL/USDC', 'Jupiter Lend Borrow · SOL/USDT'] });
    expect(asking.say('Jupiter Lend Earn · SOL')).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 2 SOL to Jupiter Lend market jupiter-lend-earn-sol on Solana' });
  });
  it('refuses what the protocol cannot do with the valid alternatives (EN and PT)', () => {
    expect(session().say('Supply my USDC on Kamino on Base', intent.goal({ asset: 'USDC', amount: '5' }, { use: 'SUPPLY', network: 'BASE' })))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Kamino Lend and Jupiter Lend are on Solana only. On Base, FloFi lends through Aave V3; to use Kamino Lend, supply on Solana') });
    const pt = session();
    pt.interfaceLanguage = 'PT';
    expect(pt.say('Aplique 5 USDC na Kamino na Base', intent.goal({ asset: 'USDC', amount: '5' }, { use: 'SUPPLY', network: 'BASE' }, {}, 'PT')))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('O Kamino Lend e o Jupiter Lend estão só na Solana. Na Base, a FloFi faz empréstimos pela Aave V3; para usar o Kamino Lend') });
    expect(session().say('Supply 3 WETH on Kamino', intent.goal({ asset: 'WETH', amount: '3' }, { use: 'SUPPLY' })))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('On Solana they lend SOL, USDC and USDT') });
    expect(session().say('I have 10 USDC on Base and want to supply it on Kamino or Jupiter Lend', intent.goal({ network: 'BASE', asset: 'USDC', amount: '10' }, { use: 'SUPPLY' })))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Name one protocol for this supply; FloFi does not choose for you') });
  });
  it('a goal that starts on another network plans the move to Solana first, then that protocol\'s supply funded by it', () => {
    const reply = session().say('I have 10 USDC on Base and want to supply it on Kamino', intent.goal({ network: 'BASE', asset: 'USDC', amount: '10' }, { use: 'SUPPLY' }))!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
    expect(reply.text).not.toMatch(/Aave/);
    const steps = (reply.command as Extract<Command, { type: 'ADD_SEQUENCE' }>).steps;
    expect(steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_CRYPTO_ACTION']);
    expect(steps[0]).toMatchObject({ input: { source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: 'USDC', amount: '10', recipient: '' } });
    // The supply spends what the bridge delivers, capped by the person's own amount (a bridge delivers at most what it sends).
    expect(lendingInput(steps[1])).toMatchObject({ selection: { action: 'supply', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, amount: '10' });
    expect(reply.notes).toContain('Its cap is your own amount: a bridge delivers at most what it sends.');
    expect(reply.notes).toContain('Real funds: nothing moves until you review and sign in your wallet.');
  });
  it('a target asset the model named but the words do not ground is asked for with the protocol\'s own assets, never replaced by the asset held', () => {
    expect(session().say('I want to turn my 5 USDC into staked sol on Kamino', intent.goal({ asset: 'USDC', amount: '5' }, { use: 'SUPPLY', asset: 'JitoSOL' })))
      .toMatchObject({ kind: 'CLARIFICATION', options: ['SOL', 'USDC', 'USDT'] });
  });
  it('an Aave V3 goal is planned exactly as before', () => {
    expect(session().say('Supply my USDC on Aave', intent.goal({ asset: 'USDC' }, { use: 'SUPPLY' }))).toMatchObject({ kind: 'CLARIFICATION', options: ['Base', 'Arbitrum One', 'Ethereum', ...whereAvalanche('Avalanche')] });
  });
});

describe('An edit of a "repay all" / "withdraw all" step keeps it whole unless the person asks for an exact amount', () => {
  const FULL_REPAY = `repay all USDC to Kamino Lend market kamino-main-usdc on Solana at most 50.1 position ${OBLIGATION}`;
  const FULL_WITHDRAW = 'withdraw all USDC from Jupiter Lend market jupiter-lend-earn-usdc on Solana expected 20';
  const lent = (s: CopilotSession) => solanaLendingDetails(s.workflow.nodes.find(node => solanaLendingDetails(node))!)!;
  function applied(sentence: string) {
    const s = session();
    expect(s.say(sentence)).toBeNull();
    s.apply();
    expect(lent(s).mode).toBe('FULL');
    return s;
  }
  it('the chat step edit keeps FULL (the amount is the new ceiling); "exact" makes it an exact amount', () => {
    const s = applied(FULL_REPAY), nodeId = s.workflow.nodes.find(node => solanaLendingDetails(node))!.nodeId;
    const kept = parseLocalCommand(`set ${nodeId} amount 60`, s.workflow, s.context, s.wallet);
    expect(kept).toMatchObject({ type: 'SET_CRYPTO_ACTION', input: { amount: '60', amountMode: 'FULL', position: OBLIGATION, selection: { protocol: 'kamino-lend', market: 'kamino-main-usdc' } } });
    const exact = parseLocalCommand(`set ${nodeId} amount 60 exact`, s.workflow, s.context, s.wallet) as Extract<Command, { type: 'SET_CRYPTO_ACTION' }>;
    expect(exact.input).toMatchObject({ amount: '60', position: OBLIGATION });
    expect(exact.input.amountMode).toBeUndefined();
  });
  it.each([['Change the amount to 60', 'EN', 'Still repay all: you authorize at most 60 USDC.'], ['Mude o valor para 60', 'PT', 'Continua pagando tudo: você autoriza no máximo 60 USDC.']] as const)(
    'a Copilot edit of a repay all: %s', (text, language, note) => {
      const s = applied(FULL_REPAY);
      s.interfaceLanguage = language;
      const reply = s.say(text, intent.edit({ amount: '60' }, {}, language))!;
      expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_CRYPTO_ACTION', input: { amount: '60', amountMode: 'FULL', position: OBLIGATION } } });
      expect(reply.notes.join(' ')).toContain(note);
      s.apply();
      expect(lent(s)).toMatchObject({ mode: 'FULL', amount: '60', position: OBLIGATION, marketId: 'kamino-main-usdc' });
    });
  it('a Copilot edit of a withdraw all keeps the expected amount FULL; "exactly" changes it to an exact withdrawal', () => {
    const s = applied(FULL_WITHDRAW);
    const kept = s.say('Change the amount to 15', intent.edit({ amount: '15' }))!;
    expect(kept, kept.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_CRYPTO_ACTION', input: { amount: '15', amountMode: 'FULL' } } });
    expect(kept.sentence).toBe('withdraw all USDC from Jupiter Lend market jupiter-lend-earn-usdc on Solana expected 15');
    const exact = session();
    expect(exact.say(FULL_WITHDRAW)).toBeNull();
    exact.apply();
    const reply = exact.say('Withdraw exactly 15 instead', intent.edit({ amount: '15' }))!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', sentence: 'withdraw 15 USDC from Jupiter Lend market jupiter-lend-earn-usdc on Solana' });
    // The edit states EXACT (the step edit keeps a FULL step FULL unless the authoring says otherwise), and the applied step is an exact withdrawal.
    expect((reply.command as Extract<Command, { type: 'SET_CRYPTO_ACTION' }>).input.amountMode).toBe('EXACT');
    exact.apply();
    expect(lent(exact)).toMatchObject({ mode: 'EXACT', amount: '15' });
  });
});

describe('Copilot facts (get_wallet_context): lending positions in the Dashboard\'s protocol-native terms', () => {
  it('states each position\'s own risk measure and limits, null when unread, never a health factor or an address', () => {
    const s = session();
    const unread = { ...vault('2000000000', '100000000'), view: { ...vault('2000000000', '100000000').view, debtRatioBps: null } };
    s.lending = { owner: OWNER, positions: positions([kamino([['SOL', '3000000000']], [['USDC', '100000000']]), unread]) };
    const card = contextCard(operationalState(s.state, s.env()));
    expect(card.wallet.solana).toEqual({ connected: true, lending: [
      { protocol: 'Kamino Lend', market: 'Kamino Main Market', supplied: ['3 SOL'], borrowed: ['100 USDC'],
        risk: { model: 'KAMINO_LTV', ltvBps: 3210, maxLtvBps: 7500, liquidationLtvBps: 8000 } },
      { protocol: 'Jupiter Lend', market: 'jupiter-lend-vault-1', supplied: ['2 SOL'], borrowed: ['100 USDC'],
        risk: { model: 'JUPITER_VAULT_RATIO', debtRatioBps: null, collateralFactorBps: 7500, liquidationThresholdBps: 8000 } }] });
    const text = JSON.stringify(card);
    expect(text).not.toMatch(/healthFactor|health factor/i);
    expect(text).not.toContain(OBLIGATION);
    expect(text).not.toContain(VAULT_POSITION);
  });
});

describe('Conversational review fixes (flofi-chat)', () => {
  const applied = (sentence: string, s = session()) => { expect(s.say(sentence)).toBeNull(); s.apply(); return s; };
  const lent = (s: CopilotSession) => solanaLendingDetails(s.workflow.nodes.find(node => solanaLendingDetails(node))!)!;
  const SUPPLY_KAMINO = 'supply 100 USDC to Kamino Lend market kamino-main-usdc on Solana';
  it.each([['Do the same on Jupiter Lend', 'EN'], ['Faça o mesmo na Jupiter Lend', 'PT']] as const)(
    'C-M1 a repeat whose words name another protocol plans that protocol from the words: %s', (text, language) => {
      const s = applied(SUPPLY_KAMINO);
      const reply = s.say(text, intent.repeat({}, {}, language))!;
      expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 100 USDC to Jupiter Lend market jupiter-lend-earn-usdc on Solana' });
      // Words that name the step's own protocol (or none) keep its protocol and market.
      expect(applied(SUPPLY_KAMINO).say('Do the same again', intent.repeat())).toMatchObject({ kind: 'PROPOSAL', sentence: SUPPLY_KAMINO });
    });
  it.each([['Move it to Jupiter Lend, still 100 USDC', 'EN'], ['Mude para a Jupiter Lend, ainda 100 USDC', 'PT']] as const)(
    'C-M1 an edit whose words name another protocol re-points the step there (the edit names it, so the step edit allows it): %s', (text, language) => {
      const s = applied(SUPPLY_KAMINO);
      s.interfaceLanguage = language;
      const reply = s.say(text, intent.edit({ amount: '100' }, {}, language))!;
      expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_CRYPTO_ACTION',
        input: { selection: { protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc', from: 'USDC' }, amount: '100' } } });
      s.apply();
      expect(lent(s)).toMatchObject({ protocol: 'jupiter-lend', marketId: 'jupiter-lend-earn-usdc', amount: '100' });
    });
  it.each([['Make it USDT', 'EN'], ['Troque para USDT', 'PT']] as const)('C-M1 an edit whose words name another asset re-plans its market: %s', (text, language) => {
    const s = applied(SUPPLY_KAMINO);
    const reply = s.say(text, intent.edit({ inputAsset: 'USDT' }, {}, language))!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_CRYPTO_ACTION', input: { selection: { protocol: 'kamino-lend', market: 'kamino-main-usdt', from: 'USDT' } } } });
  });
  it('C-M1 "use the SOL/USDT vault" moves a vault step to that vault; a market the words leave ambiguous is asked for', () => {
    // The model can only restate a field (there is no market field): the words name the vault.
    const s = applied('supply 1 SOL to Jupiter Lend market jupiter-lend-vault-1 on Solana');
    const moved = s.say('Use the SOL/USDT vault instead, still 1 SOL', intent.edit({ amount: '1' }))!;
    expect(moved, moved.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_CRYPTO_ACTION', input: { selection: { market: 'jupiter-lend-vault-2' } } } });
    // A repeat of a Kamino Lend SOL supply on Jupiter Lend: three SOL markets there, so FloFi asks with each market's button (never picks one).
    const asked = applied('supply 1 SOL to Kamino Lend market kamino-main-sol on Solana').say('Do the same on Jupiter Lend', intent.repeat())!;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['Jupiter Lend Earn · SOL', 'Jupiter Lend Borrow · SOL/USDC', 'Jupiter Lend Borrow · SOL/USDT'] });
  });
  it('C-M2 the agent rollout gates each protocol: an unapproved protocol is refused, and only approved ones are offered', () => {
    const none = session();
    none.agentRollout = ['orca-liquidity-mainnet'];
    expect(none.say('Please supply 100 USDC on Kamino', intent.action(lend('SUPPLY', { protocol: 'KAMINO_LEND', asset: 'USDC', amount: '100' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Kamino Lend is not offered in FloFi\'s chat yet') });
    const kamino = session();
    kamino.agentRollout = ['kamino-lending-mainnet'];
    expect(kamino.say('Please supply 100 USDC on Jupiter Lend', intent.action(lend('SUPPLY', { protocol: 'JUPITER_LEND', asset: 'USDC', amount: '100' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Jupiter Lend is not offered in FloFi\'s chat yet') });
    expect(session().say('Please supply 10 USDC on Solana', intent.action(lend('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '10' })))).toMatchObject({ options: ['Kamino Lend', 'Jupiter Lend'] });
    const only = session();
    only.agentRollout = ['kamino-lending-mainnet'];
    expect(only.say('Please supply 10 USDC on Solana', intent.action(lend('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '10' })))).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend'] });
  });
  it('C-M3 an Aave supply after a bridge from Solana stays an Aave supply (never refused as Solana lending); Aave on Solana alone is still refused', () => {
    const reply = session().say('Bridge 10 USDC from Solana to Base and supply 10 USDC on Aave', intent.composition([
      act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: '10' }), lend('SUPPLY', { protocol: 'AAVE_V3', asset: 'USDC', amount: '10' })]))!;
    // The Aave planner takes it (here it asks for the Aave beneficiary: this session has no EVM wallet), never the Solana lending refusal.
    expect(reply.text).not.toContain('Aave V3 is not on Solana');
    expect(reply).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringContaining('To prepare this Aave Supply') });
    expect(session().say('Please supply 10 USDC to Aave on Solana', intent.action(lend('SUPPLY', { protocol: 'AAVE_V3', asset: 'USDC', amount: '10' }))))
      .toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('Aave V3 is not on Solana') });
  });
  it.each([['Borrow USDC against my SOL and swap the borrowed USDC', 'EN', 'Which lending protocol on Solana: Kamino Lend or Jupiter Lend?'],
    ['Pegue USDC emprestado contra meu SOL e troque o USDC emprestado', 'PT', 'Qual protocolo de empréstimo na Solana: Kamino Lend ou Jupiter Lend?']] as const)(
    'C-M4 "%s" with no SOL collateral position: exactly the protocol question', (text, language, question) => {
      const s = session(positions([]));
      s.interfaceLanguage = language;
      const reply = s.say(text, intent.composition([lend('BORROW', { asset: 'USDC' }), act.swap({ network: 'SOLANA', inputAsset: 'USDC' })], language))!;
      expect(reply).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
      expect(reply.text).toContain(question);
    });
  it.each([['Borrow 50 USDC against my SOL and swap the borrowed USDC to SOL', 'EN'], ['Pegue 50 USDC emprestado contra meu SOL e troque o USDC emprestado por SOL', 'PT']] as const)(
    'C-M4 "%s": the swap spends exactly the borrow\'s delivery (one exact proposal)', (text, language) => {
      const s = session(positions([kamino([['SOL', '3000000000']], []), vault('2000000000', '0')]));
      s.interfaceLanguage = language;
      const asked = s.say(text, intent.composition([lend('BORROW', { asset: 'USDC', amount: '50' }), act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL' })], language))!;
      expect(asked.options).toEqual(['Kamino Main Market · USDC (Kamino Lend)', 'Jupiter Lend Borrow · SOL/USDC (Jupiter Lend)']);
      const picked = s.say('Jupiter Lend Borrow · SOL/USDC (Jupiter Lend)')!;
      expect(picked, picked.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
      const steps = (picked.command as Extract<Command, { type: 'ADD_SEQUENCE' }>).steps;
      expect(lendingInput(steps[0])).toMatchObject({ selection: { action: 'borrow', market: 'jupiter-lend-vault-1' }, position: VAULT_POSITION, amount: '50' });
      // The swap's cap is the borrowed amount (a borrow delivers exactly what it borrows), and the sequence funds it from the borrow.
      expect(steps[1]).toMatchObject({ type: 'ADD_SOLANA_SWAP', input: { amount: '50', from: 'USDC', to: 'SOL' } });
    });
  it.each([['Repay half of my 100 USDC Kamino loan', 'EN'], ['Pague metade do meu empréstimo de 100 USDC na Kamino', 'PT']] as const)(
    'C-1 "%s": half and a written amount are two answers — FloFi asks which, and each button settles it', (text, language) => {
      const read = positions([kamino([['SOL', '3000000000']], [['USDC', '100000001']])]);
      const s = session(read);
      s.interfaceLanguage = language;
      const asked = s.say(text, intent.action(lend('REPAY', { protocol: 'KAMINO_LEND', asset: 'USDC', amount: '100' }), language))!;
      expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: language === 'EN' ? ['Half of what FloFi reads in the position', 'Exact amount: 100 USDC']
        : ['Metade do que a FloFi ler na posição', 'Valor exato: 100 USDC'] });
      expect(s.say(asked.options[0]!)).toMatchObject({ kind: 'PROPOSAL', sentence: `repay 50 USDC to Kamino Lend market kamino-main-usdc on Solana position ${OBLIGATION}` });
      const exact = session(read);
      exact.interfaceLanguage = language;
      const again = exact.say(text, intent.action(lend('REPAY', { protocol: 'KAMINO_LEND', asset: 'USDC', amount: '100' }), language))!;
      expect(exact.say(again.options[1]!)).toMatchObject({ kind: 'PROPOSAL', sentence: 'repay 100 USDC to Kamino Lend market kamino-main-usdc on Solana' });
    });
  it('C-2 a named protocol is listed first (its overall rank kept); a named Aave is said to be outside the comparison', () => {
    const jup = session().say('Which has the best rate on Jupiter Lend for depositing USDC?')!;
    expect(jup.text).toContain('Listed with Jupiter Lend first, as you named it; each number is its overall rank by the base rate.');
    expect(jup.text.indexOf('2. Jupiter Lend Earn · USDC')).toBeLessThan(jup.text.indexOf('1. Kamino Main Market · USDC'));
    const aave = session().say('Compare Kamino and Aave for depositing USDC')!;
    expect(aave.text).toContain('This comparison is of Solana only. Aave V3 lends on Ethereum, Base and Arbitrum One'); expect(aave.text).not.toContain('not read here');
    const pt = session();
    pt.interfaceLanguage = 'PT';
    expect(pt.say('Compare a Kamino e a Aave para depositar USDC')!.text).toContain('Esta comparação é só da Solana. A Aave V3 empresta na Ethereum, na Base e na Arbitrum One');
  });
  it.each([['compare their rates', 'EN'], ['compare as taxas delas', 'PT']] as const)('C-3 "%s" while the protocol question is open compares that question, which stays open', (text, language) => {
    const s = session();
    s.interfaceLanguage = language;
    const asked = s.say('Please supply 10 USDC on Solana', intent.action(lend('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '10' }), language))!;
    expect(asked.kind).toBe('CLARIFICATION');
    const compared = s.say(text)!;
    expect(s.lendingRequests).toEqual([{ kind: 'COMPARE', queries: [{ operation: 'supply', mint: asset('USDC').mint }] }]);
    expect(compared.kind).toBe('ANSWER');
    expect(compared.text).toContain(language === 'EN' ? 'Supplying USDC on Solana' : 'Depósito de USDC na Solana');
    expect(s.say('Kamino Lend')).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 10 USDC to Kamino Lend market kamino-main-usdc on Solana' });
  });
  it('C-4 "withdraw my collateral" never offers an Earn deposit, and after a repay takes the deposit of the position it repays', () => {
    const earn = { protocol: 'jupiter-lend' as const, marketId: 'jupiter-lend-earn-usdc', manageable: true,
      view: { model: 'JUPITER_EARN' as const, fTokenMint: 'jlUSDC', shares: '5000000', underlying: token('USDC', '5000000'), slot: 470_000_002 } };
    const s = session(positions([vault('2000000000', '100000000'), earn]));
    const reply = s.say('Repay my Jupiter Lend debt and withdraw my collateral', intent.composition([lend('REPAY', { protocol: 'JUPITER_LEND' }), lend('WITHDRAW', { protocol: 'JUPITER_LEND' })]))!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL' });
    expect(stepsOf(reply.command)[1]).toMatchObject({ selection: { action: 'withdraw', market: 'jupiter-lend-vault-1', from: 'SOL' }, amountMode: 'FULL', position: VAULT_POSITION });
    const alone = session(positions([vault('2000000000', '0'), earn])).say('Withdraw my collateral from Jupiter Lend', intent.action(lend('WITHDRAW', { protocol: 'JUPITER_LEND' })))!;
    expect(alone, alone.text).toMatchObject({ kind: 'PROPOSAL', sentence: `withdraw all SOL from Jupiter Lend market jupiter-lend-vault-1 on Solana expected 2 position ${VAULT_POSITION}` });
  });
  it('C-5 a model\'s lending prose never says "safe" or "guaranteed" (EN/PT); "garantia" (collateral) is kept', () => {
    const s = session();
    const reply = s.say('What do you think of Kamino Lend for my USDC?', { ...intent.question('PROTOCOLS'), answer: 'Kamino Lend is a lending protocol on Solana. It is completely safe and your yield is guaranteed.' })!;
    const said = [reply.text, ...reply.notes].join(' ');
    expect(said).toContain('Kamino Lend is a lending protocol on Solana.');
    expect(said).not.toMatch(FORBIDDEN);
    const pt = session();
    pt.interfaceLanguage = 'PT';
    const answer = pt.say('O que você acha da Kamino Lend para o meu USDC?', { ...intent.question('PROTOCOLS', null, 'PT'), answer: 'A Kamino Lend aceita SOL como garantia. É um investimento seguro e garantido.' })!;
    const ptSaid = [answer.text, ...answer.notes].join(' ');
    expect(ptSaid).toContain('A Kamino Lend aceita SOL como garantia.');
    expect(ptSaid).not.toMatch(FORBIDDEN);
  });
  it('C-6 a read that failed for a connected owner keeps its closed code (never "connect your wallet")', () => {
    const failed = session({ unavailable: 'KAMINO_LEND_SERVICE_UNAVAILABLE' }).say('Show my lending positions on Solana')!;
    expect(failed.text).toBe('FloFi could not read your Kamino Lend and Jupiter Lend positions just now (KAMINO_LEND_SERVICE_UNAVAILABLE). Nothing is estimated; try again in a moment, or see them in Portfolio → DeFi positions.');
    const s = session();
    s.lendingReader = request => ({ owner: OWNER, comparisons: request.kind === 'COMPARE' ? request.queries.map(query => ({ key: lendingQueryKey(query), comparison: null, unavailable: 'SOLANA_LENDING_READ_TIMEOUT' })) : [] });
    s.interfaceLanguage = 'PT';
    expect(s.say('Compare a Kamino e a Jupiter Lend para depositar USDC')!.text).toContain('A FloFi não conseguiu ler agora os dados de mercado do Kamino Lend e do Jupiter Lend (SOLANA_LENDING_READ_TIMEOUT)');
  });
  it('C-8 half of a position too small to split is said as itself', () => {
    const reply = session(positions([kamino([['SOL', '3000000000']], [['USDC', '1']])])).say('Repay half of my Kamino loan', intent.action(lend('REPAY', { protocol: 'KAMINO_LEND' })))!;
    expect(reply.code).toBe('SOLANA_LENDING_AMOUNT_TOO_SMALL');
    expect(reply.text).toContain('Half of that position rounds down to nothing');
  });
  it('C-9 rate questions are not automations or leverage, and a refused lending request keeps FloFi\'s open question open', () => {
    expect(lendingLocalTurn('Compare daily supply rates on Kamino and Jupiter Lend for USDC')).toMatchObject({ kind: 'COMPARE' });
    expect(lendingLocalTurn('Keep me in the loop about Kamino lending rates')).not.toMatchObject({ kind: 'UNSUPPORTED' });
    expect(lendingLocalTurn('Supply 10 USDC to Kamino every week')).toEqual({ kind: 'UNSUPPORTED', reason: 'AUTOMATION' });
    expect(lendingLocalTurn('Loop my SOL on Kamino')).toEqual({ kind: 'UNSUPPORTED', reason: 'LEVERAGE' });
    const s = session();
    expect(s.say('Please supply 10 USDC on Solana', intent.action(lend('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '10' })))!.kind).toBe('CLARIFICATION');
    expect(s.say('Use leverage on Kamino to multiply my SOL')).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('FloFi does not offer leveraged lending') });
    expect(s.say('Kamino Lend')).toMatchObject({ kind: 'PROPOSAL', sentence: 'supply 10 USDC to Kamino Lend market kamino-main-usdc on Solana' });
  });
  it('C-10 lending reads use the Solana mainnet session owner, never an engineering Devnet owner', () => {
    const s = session(positions([kamino([['SOL', '3000000000']], [['USDC', '100000000']])]));
    s.verified = { orcaPrice: null, solanaOwner: 'DevnetOwner1111111111111111111111111111111', lendingOwner: OWNER, orcaPositions: null, remaining: [] };
    expect(s.say('Show my lending positions on Solana')!.text).toContain('Kamino Lend obligation CtV2…9yvH');
    const devnetOnly = session();
    devnetOnly.verified = { orcaPrice: null, solanaOwner: 'DevnetOwner1111111111111111111111111111111', lendingOwner: null, orcaPositions: null, remaining: [] };
    expect(devnetOnly.say('Show my lending positions on Solana')!.text).toBe('Connect your Solana wallet to read your Kamino Lend and Jupiter Lend positions.');
    expect(devnetOnly.lendingRequests).toEqual([]);
  });
  it('owner decision: a "repay all" edit whose ceiling is below what the debt read needs is warned in the chat (Review still refuses it)', () => {
    const s = applied(`repay all USDC to Kamino Lend market kamino-main-usdc on Solana at most 50.1 position ${OBLIGATION}`,
      session(positions([kamino([['SOL', '3000000000']], [['USDC', '100000000']])])));
    s.lending = { owner: OWNER, positions: positions([kamino([['SOL', '3000000000']], [['USDC', '100000000']])]) };
    const reply = s.say('Change the amount to 100', intent.edit({ amount: '100' }))!;
    expect(reply, reply.text).toMatchObject({ kind: 'PROPOSAL', command: { input: { amount: '100', amountMode: 'FULL' } } });
    expect(reply.notes.join(' ')).toContain('This ceiling is below what a repay all needs: FloFi read a debt of 100 USDC');
  });
});
