// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): the accounts a deposit that names none would meet, read before any money moves for it, say the same as the deposit's own simulation says after. MOCKED, in
 * process: nothing reaches a network.
 */
import { describe, expect, it } from 'vitest';
import { createSolanaLendingNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { KAMINO_LEND_MAINNET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { discoverSolanaLendingPositions } from '../src/solana-lending-dispatch.js';
import { simulateKaminoLending } from '../src/kamino-lend.js';
import { createMockedKaminoChain } from '../src/kamino-lend-mock.js';

const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = KAMINO_LEND_MAINNET.markets.find((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE' && m.asset.symbol === 'USDC')!, UNIT = 1_000_000n;
const REFERRER = 'So11111111111111111111111111111111111111112', FULL = { deposits: [{ reserve: USDC.reserve, liquidity: 50n * UNIT }] };
const supply = (position = 'DEFAULT'): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-kamino', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: KAMINO_LEND_MAINNET.chain, protocol: 'kamino-lend',
  operation: 'supply', market: USDC.address, asset: { mint: USDC.asset.mint, decimals: USDC.asset.decimals, program: 'spl-token' }, amount: (10n * UNIT).toString(), mode: 'EXACT', position })] });
type Chain = ReturnType<typeof createMockedKaminoChain>;
async function both(seed: (chain: Chain, owner: string) => unknown, options: Parameters<typeof createMockedKaminoChain>[0] = {}) {
  const chain = createMockedKaminoChain(options), { owner } = createMockedSolanaWallet(); chain.fundWallet(owner, 5_000_000_000n); chain.fundToken(owner, USDC.asset.mint, 100n * UNIT); seed(chain, owner);
  const { kaminoDeposits: read } = await discoverSolanaLendingPositions(chain.rpc, owner, ['kamino-lend'], NOW), result = (position?: string) => simulateKaminoLending(supply(position), owner, chain.rpc, NOW).then(() => 'OK', (cause: Error) => cause.message);
  return { read: read!, simulated: await result(), result };
}
describe('the accounts a Kamino deposit would meet, before and at its simulation', () => {
  it('none, one with a deposit and one that is empty: the deposit goes on', async () => {
    expect(await both(() => undefined)).toMatchObject({ read: { accounts: [], complete: true, opens: true }, simulated: 'OK' });
    expect(await both((chain, owner) => chain.seedObligation(owner, FULL))).toMatchObject({ read: { accounts: [{ usable: true }], complete: true }, simulated: 'OK' });
    expect(await both((chain, owner) => chain.seedObligation(owner, { deposits: [] }))).toMatchObject({ read: { accounts: [{ usable: true }], complete: true }, simulated: 'OK' });
  });
  it('a second account that is empty is listed, and either can be named', async () => {
    const { read, simulated, result } = await both((chain, owner) => { chain.seedObligation(owner, FULL); chain.seedObligation(owner, { id: 1, deposits: [] }); });
    expect(simulated).toBe('KAMINO_LEND_POSITION_AMBIGUOUS'); expect(read.accounts).toHaveLength(2); for (const { obligation, usable } of read.accounts) { expect(usable).toBe(true); expect(await result(obligation)).toBe('OK'); }
  });
  it('a Multiply account beside it is of another kind, for both', async () => {
    const { read, simulated } = await both((chain, owner) => { chain.seedObligation(owner, FULL); chain.seedObligation(owner, { address: REFERRER, tag: 1, deposits: [] }); }); expect(read.accounts).toHaveLength(1); expect(simulated).toBe('OK');
  });
  it('a wallet that was referred to Kamino, with an account or before its first, is refused by both', async () => {
    expect(await both((chain, owner) => chain.seedObligation(owner, { ...FULL, referrer: REFERRER }))).toMatchObject({ read: { accounts: [{ usable: false }] }, simulated: 'KAMINO_LEND_OBLIGATION_UNSUPPORTED' });
    expect(await both((chain, owner) => chain.seedUserMetadata(owner, { referrer: REFERRER }))).toMatchObject({ read: { accounts: [], opens: false }, simulated: 'KAMINO_LEND_OBLIGATION_UNSUPPORTED' });
  });
  it('an account in an elevation group is refused by both', async () => {
    expect(await both((chain, owner) => chain.seedObligation(owner, { ...FULL, elevationGroup: 1 }))).toMatchObject({ read: { accounts: [{ usable: false }] }, simulated: 'KAMINO_LEND_OBLIGATION_UNSUPPORTED' });
  });
  it('an account the network\'s list does not have yet is read by its address, as the simulation does', async () => {
    const behind = async (seed: (chain: Chain, owner: string) => unknown, hidden: (chain: Chain, owner: string) => string) => {
      const chain = createMockedKaminoChain({}), { owner } = createMockedSolanaWallet(); chain.fundWallet(owner, 5_000_000_000n); chain.fundToken(owner, USDC.asset.mint, 100n * UNIT); seed(chain, owner); const late = hidden(chain, owner);
      const rpc: typeof chain.rpc = async (method, params) => { const answer = await chain.rpc(method, params); return method === 'getProgramAccounts' && Array.isArray(answer) ? answer.filter(item => (item as { pubkey?: unknown }).pubkey !== late) : answer; };
      return { read: (await discoverSolanaLendingPositions(rpc, owner, ['kamino-lend'], NOW)).kaminoDeposits!, simulated: await simulateKaminoLending(supply(), owner, rpc, NOW).then(() => 'OK', (cause: Error) => cause.message) };
    };
    const second = await behind((chain, owner) => chain.seedObligation(owner, FULL), (chain, owner) => chain.seedObligation(owner, { id: 1, deposits: [] }));
    expect(second.simulated).toBe('KAMINO_LEND_POSITION_AMBIGUOUS'); expect(second.read).toMatchObject({ complete: true, accounts: [{ usable: true }, { usable: true }] });
    expect(await behind(() => undefined, (chain, owner) => chain.seedObligation(owner, FULL))).toMatchObject({ read: { complete: true, accounts: [{ usable: true }] }, simulated: 'OK' });
  });
  it('a list the network refuses proves nothing, for both', async () => {
    expect(await both((chain, owner) => chain.seedObligation(owner, FULL), { programAccounts: 'DENIED' })).toMatchObject({ read: { complete: false }, simulated: 'KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE' });
  });
});
