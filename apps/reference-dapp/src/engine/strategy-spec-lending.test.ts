// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (developers review DEV-1..DEV-4): the lending members of the strategy contract. Required fields follow the
 * member the network selects — the engineering contract's member for an engineering test network, so Aave on base-sepolia keeps its beneficiary;
 * a strategy that names a Kamino Lend / Jupiter Lend `protocol` is reported against the Solana member when it has no network or a non-Aave one; the
 * refusals the Developer API documents are the engine's own closed codes; and an agent-rollout refusal is a 422 capability, never a 500.
 */
import { describe, expect, it } from 'vitest';
import { strategyRequiredFields, strategySpecIssues } from './strategy-spec';
import { composeWorkflow } from './strategy-engine';
import { classify } from '../developer/errors.ts';
import { PlatformRefusal } from '../platform/index.ts';

describe('strategyRequiredFields for lending actions', () => {
  it('a public network selects its own member: Aave on Base needs a beneficiary, Solana needs the protocol', () => {
    expect(strategyRequiredFields('supply', 'base')).toEqual(['network', 'asset', 'amount', 'beneficiary']);
    expect(strategyRequiredFields('supply', 'solana')).toEqual(['network', 'protocol', 'asset', 'amount']);
    expect(strategyRequiredFields('withdraw', 'ethereum')).toEqual(['network', 'asset', 'amount']);
  });
  it('an engineering test network selects the engineering Aave member before intersecting (DEV-1): base-sepolia keeps its beneficiary', () => {
    for (const action of ['supply', 'borrow', 'repay'] as const) {
      expect(strategyRequiredFields(action, 'base-sepolia'), action).toEqual(['network', 'asset', 'amount', 'beneficiary']);
      expect(strategyRequiredFields(action, 'ethereum-sepolia'), action).toContain('beneficiary');
    }
    expect(strategyRequiredFields('withdraw', 'base-sepolia')).toEqual(['network', 'asset', 'amount']);
  });
  it('without a network (or with one no member names), only what every member requires', () => {
    expect(strategyRequiredFields('supply')).toEqual(['network', 'asset', 'amount']);
    expect(strategyRequiredFields('supply', 'nowhere')).toEqual(['network', 'asset', 'amount']);
  });
});

describe('strategySpecIssues for lending actions (DEV-2)', () => {
  const kamino = { action: 'supply', protocol: 'kamino', asset: 'USDC', amount: '1' };
  it('a protocol without a network is reported against the Solana member: only the network is missing', () => {
    expect(strategySpecIssues(kamino)).toEqual([{ path: '/network', rule: 'required' }]);
  });
  it('a protocol with a network that is not an Aave network is the Solana member\'s (its network must be solana)', () => {
    const issues = strategySpecIssues({ ...kamino, network: 'robinhood' });
    expect(issues.some(issue => issue.path === '/network')).toBe(true);
    expect(issues.some(issue => issue.path === '/beneficiary' || issue.path === '/protocol')).toBe(false);
  });
  it('a protocol on an Aave network stays the Aave member\'s: the protocol is the unexpected field', () => {
    const issues = strategySpecIssues({ ...kamino, network: 'base', beneficiary: '0x' + '1'.repeat(40) });
    expect(issues).toContainEqual({ path: '/protocol', rule: 'additionalProperties' });
  });
  it('without a protocol the Aave member answers as before; a valid Solana strategy has no issues', () => {
    expect(strategySpecIssues({ action: 'supply', network: 'base', asset: 'USDC', amount: '1' })).toEqual([{ path: '/beneficiary', rule: 'required' }]);
    expect(strategySpecIssues({ ...kamino, network: 'solana' })).toEqual([]);
  });
});

describe('the Solana lending refusals the Developer API documents (DEV-4)', () => {
  const refusal = (strategy: unknown) => { const result = composeWorkflow(strategy); return result.ok === false ? result.code : null; };
  const spec = (patch: Record<string, unknown>) => ({ action: 'supply', network: 'solana', protocol: 'jupiter-lend', asset: 'USDC', amount: '1', ...patch });
  it('compose refuses with the engine\'s closed SOLANA_LENDING_* codes, classified as 400 INVALID_STRATEGY', () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [{ asset: 'SOL' }, 'SOLANA_LENDING_MARKET_REQUIRED'],
      [{ market: 'kamino-main-usdc' }, 'SOLANA_LENDING_MARKET_PROTOCOL_MISMATCH'],
      [{ market: 'jupiter-lend-earn-usdt' }, 'SOLANA_LENDING_MARKET_ASSET_MISMATCH'],
      [{ action: 'borrow', market: 'jupiter-lend-earn-usdc' }, 'SOLANA_LENDING_MARKET_UNSUPPORTED'],
      [{ position: '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF' }, 'SOLANA_LENDING_POSITION_UNSUPPORTED'],
      [{ action: 'borrow', asset: 'SOL' }, 'SOLANA_LENDING_ASSET_UNSUPPORTED'],
      [{ amount: '1.0000001' }, 'SOLANA_LENDING_AMOUNT_PRECISION'],
      [{ amount: '0' }, 'SOLANA_LENDING_AMOUNT_INVALID'],
    ];
    for (const [patch, code] of cases) {
      expect(refusal(spec(patch)), code).toBe(code);
      expect([classify(new Error(code), 'compose').code, classify(new Error(code), 'compose').status], code).toEqual(['INVALID_STRATEGY', 400]);
    }
    expect(refusal(spec({}))).toBeNull();
  });
  it('a Solana lending strategy is real funds (mainnet only), so a sandbox key cannot create it (403 MAINNET_DISABLED, SANDBOX_TEST_FUNDS_ONLY)', () => {
    const composed = composeWorkflow(spec({}));
    expect(composed.ok !== false && composed.fundsClass).toBe('REAL_FUNDS');
    expect([classify(new Error('SANDBOX_TEST_FUNDS_ONLY')).code, classify(new Error('SANDBOX_TEST_FUNDS_ONLY')).status]).toEqual(['MAINNET_DISABLED', 403]);
  });
  it('a preview without a Solana subject is SOLANA_WALLET_REQUIRED (400 INVALID_REQUEST); an agent-rollout refusal is 422 CAPABILITY_NOT_SUPPORTED (DEV-3)', () => {
    expect([classify(new PlatformRefusal('SOLANA_WALLET_REQUIRED'), 'simulate').code, classify(new PlatformRefusal('SOLANA_WALLET_REQUIRED'), 'simulate').status])
      .toEqual(['INVALID_REQUEST', 400]);
    const rollout = classify(new PlatformRefusal('AGENT_ROLLOUT_NOT_APPROVED'), 'other');
    expect([rollout.code, rollout.status, rollout.reason]).toEqual(['CAPABILITY_NOT_SUPPORTED', 422, 'AGENT_ROLLOUT_NOT_APPROVED']);
  });
});
