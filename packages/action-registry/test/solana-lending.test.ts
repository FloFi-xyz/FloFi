// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the pinned Solana lending registry (Kamino Lend Main Market reserves, Jupiter Lend Earn and Borrow
 * vaults) and its execution capability rows. Every pin is a valid 32-byte base58 key, unique, and the Anchor discriminators equal the hashes of
 * their official instruction and account names. The capability rows claim no evidence ceiling.
 */
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { createSolanaLendingNode, type SolanaLendingFields } from '@defi-workflow-engine/workflow-contracts';
import { executionCapabilityRegistry, resolveNodeCapability, resolveWorkflowCapability } from '../src/execution-capabilities.js';
import { JUPITER_LEND_MAINNET, JUPITER_LEND_PROGRAM, KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, SOLANA_LENDING_ASSETS, SOLANA_LENDING_PROFILES,
  SOLANA_LENDING_SYSTEM, solanaLendingAssetOf, solanaLendingMarket, solanaLendingMarketById, solanaLendingMarketsFor, solanaLendingProfile,
  type SolanaLendingMarket } from '../src/solana-lending.js';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '../src/jupiter-solana.js';

const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Strict base58 decode (Bitcoin alphabet); returns null for any character outside it. */
function base58Bytes(text: string): Uint8Array | null {
  let value = 0n;
  for (const char of text) { const digit = ALPHABET.indexOf(char); if (digit < 0) return null; value = value * 58n + BigInt(digit); }
  const bytes: number[] = [];
  while (value > 0n) { bytes.unshift(Number(value & 0xffn)); value >>= 8n; }
  for (const char of text) { if (char !== '1') break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}
const is32 = (address: string) => base58Bytes(address)?.length === 32;
const hex8 = (text: string) => Buffer.from(sha256(new TextEncoder().encode(text))).subarray(0, 8).toString('hex');
const pinsOf = (market: SolanaLendingMarket): string[] => market.product === 'KAMINO_RESERVE'
  ? [market.address, market.reserve, market.lendingMarket, market.asset.mint, ...Object.values(market.vaults)]
  : market.product === 'JUPITER_EARN' ? [market.address, market.lending, market.asset.mint, market.fTokenMint, market.tokenReserve, market.supplyPosition, market.rewardsRateModel, market.liquidityVault]
    : [market.address, market.vaultConfig, market.collateral.mint, market.debt.mint];
const markets = SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.map(market => ({ profile, market })));

describe('Solana lending registry pins', () => {
  it('names two independent mainnet-beta profiles with the build naming contract', () => {
    expect(SOLANA_LENDING_PROFILES.map(p => [p.protocol, p.adapterId, p.providerLabel, p.flow, p.idPrefix, p.codePrefix])).toEqual([
      ['kamino-lend', 'kamino.klend', 'Kamino Lend', 'kamino-lending', 'kamino', 'KAMINO_LEND'],
      ['jupiter-lend', 'jupiter.lend', 'Jupiter Lend', 'jupiter-lend', 'jlend', 'JUPITER_LEND']]);
    for (const profile of SOLANA_LENDING_PROFILES) {
      expect(profile).toMatchObject({ network: 'Solana', cluster: 'mainnet-beta', chain: MAINNET, genesisHash: JUPITER_SOLANA_MAINNET.genesisHash, walletChain: 'solana:mainnet',
        environment: 'MAINNET', provenance: 'PUBLIC_MAINNET', executedEvidence: 'PUBLIC_EXECUTED', bundleEnvironment: 'MAINNET_EXECUTED', realFunds: true, baseFeeLamports: '5000',
        computeUnitPriceMicroLamports: '200000', reviewTtlSeconds: 60, minimumLiquidationMultiple: 2 });
      expect(profile.officialSources.every(url => url.startsWith('https://'))).toBe(true);
      expect(profile.explorerTx('sig')).toBe(`${JUPITER_SOLANA_MAINNET.explorer}/tx/sig`);
      expect(Object.isFrozen(profile) && Object.isFrozen(profile.markets) && profile.markets.every(m => Object.isFrozen(m))).toBe(true);
      // Jupiter alone remains the swap aggregator: no lending profile uses its swap adapter.
      expect(profile.adapterId).not.toBe('jupiter.swap-v2');
    }
    expect(solanaLendingProfile('kamino-lend')).toBe(KAMINO_LEND_MAINNET);
    expect(solanaLendingProfile('jupiter-lend', MAINNET)).toBe(JUPITER_LEND_MAINNET);
    expect(solanaLendingProfile('kamino-lend', DEVNET)).toBeNull();
    expect(solanaLendingProfile('jupiter', MAINNET)).toBeNull();
    expect(solanaLendingProfile('aave-v3', MAINNET)).toBeNull();
  });
  it('pins only valid, distinct 32-byte base58 addresses', () => {
    const programs = [...Object.values(SOLANA_LENDING_SYSTEM), KAMINO_LEND_PROGRAM.klend, KAMINO_LEND_PROGRAM.farms, KAMINO_LEND_PROGRAM.scope, ...Object.values(KAMINO_MAIN_MARKET).filter(v => v !== 'Main Market'),
      JUPITER_LEND_PROGRAM.liquidity, JUPITER_LEND_PROGRAM.lending, JUPITER_LEND_PROGRAM.vaults, JUPITER_LEND_PROGRAM.oracle, JUPITER_LEND_PROGRAM.rewardsRateModel,
      JUPITER_LEND_PROGRAM.liquidityPda, JUPITER_LEND_PROGRAM.lendingAdmin, JUPITER_LEND_PROGRAM.vaultAdmin];
    for (const address of [...programs, ...markets.flatMap(({ market }) => pinsOf(market))]) expect(is32(address), address).toBe(true);
    expect(new Set(programs).size).toBe(programs.length);
    // Every market-specific account is unique across both protocols (assets are shared by design).
    // (`address` is the reserve / Lending PDA / vault config itself, so each market's own list is de-duplicated first.)
    const specific = markets.flatMap(({ market }) => [...new Set(pinsOf(market))].filter(a => !SOLANA_LENDING_ASSETS.some(asset => asset.mint === a) && a !== KAMINO_MAIN_MARKET.address));
    expect(new Set(specific).size).toBe(specific.length);
    expect(specific.length).toBe(3 * 5 + 3 * 6 + 2 * 1);
    expect(new Set(markets.map(({ market }) => market.address)).size).toBe(markets.length);
    expect(new Set(markets.map(({ market }) => market.id)).size).toBe(markets.length);
    expect(base58Bytes('0OIl')).toBeNull();
  });
  it('lists exactly the verified SOL, USDC and USDT assets, SOL as wrapped SOL', () => {
    expect(SOLANA_LENDING_ASSETS.map(a => [a.symbol, a.mint, a.decimals, a.program, a.native])).toEqual([
      ['SOL', SOLANA_MAINNET_TOKENS.SOL.mint, 9, 'spl-token', true], ['USDC', SOLANA_MAINNET_TOKENS.USDC.mint, 6, 'spl-token', false],
      ['USDT', SOLANA_MAINNET_TOKENS.USDT.mint, 6, 'spl-token', false]]);
    expect(SOLANA_LENDING_ASSETS[0]!.mint).toBe('So11111111111111111111111111111111111111112');
  });
  it('keeps markets per protocol and operations per product', () => {
    expect(KAMINO_LEND_MAINNET.markets.map(m => m.id)).toEqual(['kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt']);
    expect(JUPITER_LEND_MAINNET.markets.map(m => m.id)).toEqual(['jupiter-lend-earn-sol', 'jupiter-lend-earn-usdc', 'jupiter-lend-earn-usdt', 'jupiter-lend-vault-1', 'jupiter-lend-vault-2']);
    for (const { profile, market } of markets) {
      expect(market.protocol).toBe(profile.protocol);
      if (market.product === 'KAMINO_RESERVE') {
        expect(profile.protocol).toBe('kamino-lend');
        expect(market.operations).toEqual(['supply', 'borrow', 'repay', 'withdraw']);
        expect([market.address, market.lendingMarket]).toEqual([market.reserve, KAMINO_MAIN_MARKET.address]);
      } else if (market.product === 'JUPITER_EARN') {
        expect(profile.protocol).toBe('jupiter-lend');
        // Earn is never collateral: no borrow and no repay.
        expect(market.operations).toEqual(['supply', 'withdraw']);
        expect(market.address).toBe(market.lending);
      } else {
        expect(profile.protocol).toBe('jupiter-lend');
        expect(market.operations).toEqual(['supply', 'borrow', 'repay', 'withdraw']);
        expect(market.address).toBe(market.vaultConfig);
        expect(market.collateral.symbol).toBe('SOL');
      }
    }
    expect(JUPITER_LEND_MAINNET.markets.filter(m => m.product === 'JUPITER_VAULT').map(m => m.product === 'JUPITER_VAULT' ? [m.vaultId, m.debt.symbol] : null))
      .toEqual([[1, 'USDC'], [2, 'USDT']]);
  });
  it('maps operations to the asset they move: vault collateral for supply/withdraw, vault debt for borrow/repay', () => {
    const vault = solanaLendingMarketById('jupiter-lend-vault-2')!.market, earn = solanaLendingMarketById('jupiter-lend-earn-usdt')!.market;
    expect(solanaLendingAssetOf(vault, 'supply')?.symbol).toBe('SOL');
    expect(solanaLendingAssetOf(vault, 'withdraw')?.symbol).toBe('SOL');
    expect(solanaLendingAssetOf(vault, 'borrow')?.symbol).toBe('USDT');
    expect(solanaLendingAssetOf(vault, 'repay')?.symbol).toBe('USDT');
    expect(solanaLendingAssetOf(earn, 'supply')?.symbol).toBe('USDT');
    expect(solanaLendingAssetOf(earn, 'borrow')).toBeNull();
    expect(solanaLendingAssetOf(earn, 'repay')).toBeNull();
    const kamino = solanaLendingMarketById('kamino-main-sol')!;
    expect(kamino.profile).toBe(KAMINO_LEND_MAINNET);
    for (const op of ['supply', 'borrow', 'repay', 'withdraw'] as const) expect(solanaLendingAssetOf(kamino.market, op)?.symbol).toBe('SOL');
    expect(solanaLendingMarketById('kamino-main-btc')).toBeNull();
  });
  it('selects markets by exact asset identity and by on-chain address, never by symbol', () => {
    const usdc = SOLANA_MAINNET_TOKENS.USDC.mint, sol = SOLANA_MAINNET_TOKENS.SOL.mint;
    expect(solanaLendingMarketsFor(JUPITER_LEND_MAINNET, 'borrow', usdc).map(m => m.id)).toEqual(['jupiter-lend-vault-1']);
    expect(solanaLendingMarketsFor(JUPITER_LEND_MAINNET, 'supply', usdc).map(m => m.id)).toEqual(['jupiter-lend-earn-usdc']);
    expect(solanaLendingMarketsFor(JUPITER_LEND_MAINNET, 'supply', sol, 9).map(m => m.id)).toEqual(['jupiter-lend-earn-sol', 'jupiter-lend-vault-1', 'jupiter-lend-vault-2']);
    expect(solanaLendingMarketsFor(JUPITER_LEND_MAINNET, 'repay', sol)).toEqual([]);
    expect(solanaLendingMarketsFor(KAMINO_LEND_MAINNET, 'borrow', usdc, 6).map(m => m.id)).toEqual(['kamino-main-usdc']);
    expect(solanaLendingMarketsFor(KAMINO_LEND_MAINNET, 'borrow', usdc, 9)).toEqual([]);
    expect(solanaLendingMarketsFor(KAMINO_LEND_MAINNET, 'withdraw')).toHaveLength(3);
    for (const { profile, market } of markets) expect(solanaLendingMarket(profile, market.address)).toBe(market);
    // A market address belongs to exactly one protocol.
    expect(solanaLendingMarket(KAMINO_LEND_MAINNET, solanaLendingMarketById('jupiter-lend-earn-usdc')!.market.address)).toBeNull();
    expect(solanaLendingMarket(JUPITER_LEND_MAINNET, solanaLendingMarketById('kamino-main-usdc')!.market.address)).toBeNull();
    expect(solanaLendingMarket(KAMINO_LEND_MAINNET, usdc)).toBeNull();
    expect(solanaLendingMarket(KAMINO_LEND_MAINNET, 'USDC')).toBeNull();
  });
  it('pins Anchor discriminators equal to sha256 of the official instruction and account names', () => {
    const k = KAMINO_LEND_PROGRAM.instructions, j = JUPITER_LEND_PROGRAM.instructions;
    expect(Object.fromEntries(Object.entries({ initUserMetadata: 'init_user_metadata', initObligation: 'init_obligation', refreshReserve: 'refresh_reserve',
      refreshObligation: 'refresh_obligation', initObligationFarmsForReserve: 'init_obligation_farms_for_reserve',
      depositV2: 'deposit_reserve_liquidity_and_obligation_collateral_v2', borrowV2: 'borrow_obligation_liquidity_v2', repayV2: 'repay_obligation_liquidity_v2',
      withdrawV2: 'withdraw_obligation_collateral_and_redeem_reserve_collateral_v2' }).map(([key, name]) => [key, hex8(`global:${name}`)]))).toEqual(k);
    expect(Object.fromEntries(Object.entries({ deposit: 'deposit', withdraw: 'withdraw', redeem: 'redeem', initPosition: 'init_position', operate: 'operate',
      initTick: 'init_tick', initTickIdLiquidation: 'init_tick_id_liquidation', initBranch: 'init_branch', getExchangeRateOperate: 'get_exchange_rate_operate' })
      .map(([key, name]) => [key, hex8(`global:${name}`)]))).toEqual(j);
    const kAccounts = { lendingMarket: 'LendingMarket', reserve: 'Reserve', obligation: 'Obligation', userMetadata: 'UserMetadata' } as const;
    for (const [key, name] of Object.entries(kAccounts)) expect(KAMINO_LEND_PROGRAM.accounts[key as keyof typeof kAccounts].discriminator, name).toBe(hex8(`account:${name}`));
    const jAccounts = { lending: 'Lending', tokenReserve: 'TokenReserve', userSupplyPosition: 'UserSupplyPosition', userBorrowPosition: 'UserBorrowPosition', rateModel: 'RateModel',
      lendingRewardsRateModel: 'LendingRewardsRateModel', vaultConfig: 'VaultConfig', vaultState: 'VaultState', vaultMetadata: 'VaultMetadata', position: 'Position', oracle: 'Oracle' } as const;
    for (const [key, name] of Object.entries(jAccounts)) expect(JUPITER_LEND_PROGRAM.accounts[key as keyof typeof jAccounts].discriminator, name).toBe(hex8(`account:${name}`));
    expect(KAMINO_LEND_PROGRAM.accounts.reserve.size).toBe(8624);
    expect(KAMINO_LEND_PROGRAM.accounts.lendingMarket.size).toBe(4664);
    // Jupiter's vault `operate` and liquidity `operate` share the 8 bytes on different programs; the vault program is the one pinned here.
    expect(JUPITER_LEND_PROGRAM.instructions.operate).toBe('d96ad06374972a87');
  });
});

describe('Solana lending execution capability rows', () => {
  const sol = { mint: SOLANA_MAINNET_TOKENS.SOL.mint, decimals: 9, program: 'spl-token' } as const;
  const fields = (protocol: SolanaLendingFields['protocol'], operation: SolanaLendingFields['operation'], chain = MAINNET): SolanaLendingFields => ({ chain, protocol, operation,
    market: protocol === 'kamino-lend' ? solanaLendingMarketById('kamino-main-sol')!.market.address : solanaLendingMarketById('jupiter-lend-vault-1')!.market.address,
    asset: protocol === 'jupiter-lend' && (operation === 'borrow' || operation === 'repay') ? { mint: SOLANA_MAINNET_TOKENS.USDC.mint, decimals: 6, program: 'spl-token' } : sol,
    amount: '1000000', mode: 'EXACT', position: 'DEFAULT' });
  it('has one MAINNET row per adapter and operation, owner wallet only, with no evidence ceiling', () => {
    for (const adapter of ['kamino.klend', 'jupiter.lend'])
      for (const action of ['supply', 'borrow', 'repay', 'withdraw']) {
        const rows = executionCapabilityRegistry.filter(row => row.actionType === action && row.adapterId === adapter);
        expect(rows, `${adapter} ${action}`).toHaveLength(1);
        expect(rows[0]).toMatchObject({ chainId: MAINNET, environment: 'MAINNET', adapterVersion: '1.0.0', executionKind: 'DIRECT_TRANSACTION', evidenceMaturity: null,
          requirements: ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], authorizationModes: ['A'] });
        expect(Object.values(rows[0]!.capabilities).every(Boolean)).toBe(true);
      }
    // The swap adapter keeps its own single row; no lending row names it.
    expect(executionCapabilityRegistry.filter(row => row.adapterId === 'jupiter.swap-v2').map(row => row.actionType)).toEqual(['asset.swap.exact-input']);
    expect(executionCapabilityRegistry.filter(row => ['supply', 'borrow', 'repay', 'withdraw'].includes(row.actionType) && row.chainId.startsWith('solana:'))
      .every(row => row.adapterId === 'kamino.klend' || row.adapterId === 'jupiter.lend')).toBe(true);
  });
  it.each(['kamino-lend', 'jupiter-lend'] as const)('resolves every %s node on mainnet-beta and refuses Devnet', protocol => {
    for (const operation of ['supply', 'borrow', 'repay', 'withdraw'] as const) {
      const node = createSolanaLendingNode('node-001', fields(protocol, operation));
      const resolved = resolveNodeCapability(node, { environment: 'MAINNET' });
      expect(resolved).toMatchObject({ adapterId: protocol === 'kamino-lend' ? 'kamino.klend' : 'jupiter.lend', blockers: [], evidenceCeiling: null });
      expect(resolved.profile).toMatchObject({ chainId: MAINNET, actionType: operation, evidenceMaturity: null });
      expect(resolved.adapterId).not.toBe('jupiter.swap-v2');
      const workflow = resolveWorkflowCapability({ nodes: [node] }, { environment: 'MAINNET', runtime: { walletConnected: true, walletChainId: MAINNET, artifacts: 'CURRENT' } });
      expect(workflow).toMatchObject({ executionSupported: true, executionReady: true, blockers: [], evidenceCeiling: null });
      expect(resolveNodeCapability(node, { environment: 'PUBLIC_TESTNET' }).blockers[0]?.code).toBe('PUBLIC_EXECUTION_NOT_ENABLED');
      expect(resolveNodeCapability(node, { environment: 'MOCK' }).blockers[0]?.code).toBe('ENVIRONMENT_NOT_SUPPORTED');
      const devnet = createSolanaLendingNode('node-001', fields(protocol, operation, DEVNET));
      expect(resolveNodeCapability(devnet, { environment: 'MAINNET' }).blockers[0]?.code).toBe('CHAIN_NOT_SUPPORTED');
      expect(resolveNodeCapability(devnet, { environment: 'PUBLIC_TESTNET' }).blockers[0]?.code).toBe('CHAIN_NOT_SUPPORTED');
    }
  });
  it('refuses an unknown adapter version', () => {
    const node = createSolanaLendingNode('node-001', fields('kamino-lend', 'supply'));
    node.adapterConstraints.adapters[0]!.version = '2.0.0';
    expect(resolveNodeCapability(node, { environment: 'MAINNET' }).blockers[0]?.code).toBe('ADAPTER_VERSION_UNSUPPORTED');
  });
});
