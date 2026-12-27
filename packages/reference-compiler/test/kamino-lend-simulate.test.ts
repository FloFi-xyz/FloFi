// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createSolanaLendingNode, type SemanticWorkflow, type SolanaLendingAmountMode, type SolanaLendingOperation } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, toBase64 } from '../src/solana.js';
import type { SolanaRpc } from '../src/solana-swap.js';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { applyMockedPhantomLighthouseGuards } from '../src/lighthouse-mock.js';
import { assertSolanaLendingReview, verifySignedSolanaLending, type SolanaLendingReview } from '../src/solana-lending.js';
import { discoverKaminoPositions, kaminoFarmUserStateAddress, kaminoObligationAddress, kaminoObligationManageable, kaminoUserMetadataAddress, readKaminoMarkets,
  readKaminoPositionAfter, simulateKaminoLending } from '../src/kamino-lend.js';
import { createMockedKaminoChain, mockedKaminoRent, type MockedKaminoOptions } from '../src/kamino-lend-mock.js';
import type { KaminoObligationView } from '../src/solana-lending.js';
import { SOLANA_CLOCK_SYSVAR } from '../src/kamino-farms.js';

/** MOCKED engine certification: a deterministic in-process chain seeded with real Main Market bytes; nothing reaches a public network or signs for real. */
const NOW = Date.parse('2026-11-29T04:00:00.000Z'), CHAIN = KAMINO_LEND_MAINNET.chain, KLEND = KAMINO_LEND_PROGRAM.klend;
const pins = KAMINO_LEND_MAINNET.markets.filter((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE');
const SOL = pins.find(m => m.asset.symbol === 'SOL')!, USDC = pins.find(m => m.asset.symbol === 'USDC')!, USDT = pins.find(m => m.asset.symbol === 'USDT')!;
const SOL_FARM = '955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX', USDC_FARM = 'JAvnB9AKtgPsTEoKmn24Bq64UMoYcrtWtq42HHBdsPkh';
const USDC_UNIT = 1_000_000n, SOL_UNIT = 1_000_000_000n, U64_MAX = (1n << 64n) - 1n;
function workflow(operation: SolanaLendingOperation, market: KaminoReserveMarket, amount: bigint, mode: SolanaLendingAmountMode = 'EXACT', position = 'DEFAULT'): SemanticWorkflow {
  return { schemaVersion: '1.0.0', workflowId: 'workflow-kamino', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: CHAIN, protocol: 'kamino-lend',
    operation, market: market.address, asset: { mint: market.asset.mint, decimals: market.asset.decimals, program: 'spl-token' }, amount: amount.toString(), mode, position })] };
}
function setup(options: MockedKaminoOptions = {}, lamports = 5n * SOL_UNIT) {
  const chain = createMockedKaminoChain(options), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, lamports);
  return { chain, wallet, owner: wallet.owner };
}
const instructionsOf = (review: SolanaLendingReview) =>
  decompileMessageV0(parseMessageV0(parseTransaction(fromBase64(review.unsignedTransaction, 2048)).message), review.lookupTables);
const names = (review: SolanaLendingReview) => review.instructions.map(ix => ix.name);
/** Sign with the MOCKED wallet, verify the signed bytes against the Review and land them on the MOCKED chain. */
async function land(chain: ReturnType<typeof createMockedKaminoChain>, wallet: ReturnType<typeof createMockedSolanaWallet>, review: SolanaLendingReview) {
  assertSolanaLendingReview(review, review.workflow, wallet.owner, chain.state.blockHeight, NOW + 1_000);
  const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
  const signature = await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]);
  expect(signature).toBe(signed.signature);
  const status = (await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: { err: unknown }[] }).value[0]!;
  return { signed, status };
}
const view = (v: SolanaLendingReview['after']) => v as KaminoObligationView;

describe('Kamino Lend supply', () => {
  it('first USDC deposit of a new wallet: user metadata, obligation and farm user state in the same reviewed transaction', async () => {
    const { chain, wallet, owner } = setup(), ata = chain.fundToken(owner, USDC.asset.mint, 100n * USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    const obligation = kaminoObligationAddress(owner), farm = kaminoFarmUserStateAddress(USDC_FARM, obligation);
    expect(names(review)).toEqual(['SetComputeUnitLimit', 'SetComputeUnitPrice', 'CreateIdempotent', 'init_user_metadata', 'init_obligation', 'init_obligation_farms_for_reserve',
      'refresh_reserve', 'refresh_obligation', 'deposit_reserve_liquidity_and_obligation_collateral_v2']);
    expect(review).toMatchObject({ format: 'gryloo.solana-lending-review.v1', protocol: 'kamino-lend', adapterId: 'kamino.klend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE',
      marketId: 'kamino-main-usdc', market: USDC.reserve, operation: 'supply', mode: 'EXACT', owner, amount: '10000000', simulatedAmount: '10000000', maximumSpend: '10000000',
      minimumReceive: '0', computeUnitPrice: '200000', provider: null, position: { kind: 'KAMINO_OBLIGATION', address: obligation, id: '0', created: true },
      risk: { model: 'KAMINO_LTV', applies: false, passed: true }, lookupTables: { [KAMINO_MAIN_MARKET.lookupTable]: expect.any(Array) } });
    expect(review.setup).toEqual([{ kind: 'USER_METADATA', address: kaminoUserMetadataAddress(owner), lamports: mockedKaminoRent(1032).toString(), recoverable: false },
      { kind: 'OBLIGATION', address: obligation, lamports: mockedKaminoRent(3344).toString(), recoverable: false },
      { kind: 'FARM_USER_STATE', address: farm, lamports: mockedKaminoRent(920).toString(), recoverable: false }]);
    expect(review.accountCreationLamports).toBe((mockedKaminoRent(1032) + mockedKaminoRent(3344) + mockedKaminoRent(920)).toString());
    expect(BigInt(review.maximumNetworkCostLamports)).toBe(BigInt(review.estimatedFeeLamports) + BigInt(review.accountCreationLamports));
    expect(BigInt(review.estimatedFeeLamports)).toBe(5000n + (BigInt(review.computeUnitLimit) * 200_000n + 999_999n) / 1_000_000n);
    expect(view(review.before)).toMatchObject({ exists: false, deposits: [], borrows: [], source: 'CHAIN_RECOMPUTED' });
    expect(view(review.after)).toMatchObject({ exists: true, source: 'SIMULATED', deposits: [{ reserve: USDC.reserve, symbol: 'USDC' }], borrows: [] });
    expect(BigInt(view(review.after).deposits[0]!.amount)).toBeGreaterThanOrEqual(10n * USDC_UNIT - 1n);
    expect(review.simulationResult.tokens).toEqual([{ account: ata, mint: USDC.asset.mint, decimals: 6, role: 'ASSET', before: '100000000', after: '90000000', closed: false }]);
    expect(review.policy.allowlists.functions).toEqual([{ chainId: CHAIN, contract: KLEND, functionId: 'deposit-reserve-liquidity-and-obligation-collateral-v2' }]);
    expect(review.manifest.spendLimits[0]).toMatchObject({ asset: { address: USDC.asset.mint, decimals: 6 }, maximumAmount: '10000000' });
    expect(review.policy.accountRiskRules).toEqual([]);
    expect((review.plan.segments[0]!.steps[0] as { payloadHash?: string }).payloadHash).toBe(review.messageHash);
    // The compiled message resolves to exactly the reviewed instructions with the chain-read lookup table.
    const ixs = instructionsOf(review);
    expect(ixs.map(ix => ix.programId).slice(-1)).toEqual([KLEND]);
    expect(ixs.at(-1)!.accounts[14]!.pubkey).toBe(farm);
    const { status, signed } = await land(chain, wallet, review);
    expect(status.err).toBeNull();
    expect(chain.tokenBalance(ata)).toBe(90n * USDC_UNIT);
    const after = await readKaminoPositionAfter(chain.rpc, review, chain.state.slot);
    expect(after).toMatchObject({ exists: true, source: 'CHAIN_RECOMPUTED', deposits: [{ reserve: USDC.reserve, amount: view(review.after).deposits[0]!.amount }] });
    // Reconciliation metadata: exact balances and the loaded lookup-table addresses.
    const tx = await chain.rpc('getTransaction', [signed.signature, { encoding: 'base64', maxSupportedTransactionVersion: 0 }]) as { version: number; meta: { err: unknown; loadedAddresses: { writable: string[]; readonly: string[] };
        preTokenBalances: { mint: string; uiTokenAmount: { amount: string } }[]; postTokenBalances: { mint: string; owner: string; uiTokenAmount: { amount: string } }[] } };
    expect(tx.version).toBe(0);
    expect(tx.meta.err).toBeNull();
    expect(tx.meta.loadedAddresses.writable.length + tx.meta.loadedAddresses.readonly.length).toBeGreaterThan(5);
    expect(tx.meta.postTokenBalances.find(b => b.owner === owner && b.mint === USDC.asset.mint)!.uiTokenAmount.amount).toBe('90000000');
  });
  it('supplies native SOL into an existing obligation: refreshes its other reserve first, wraps exactly the amount and unwraps afterwards', async () => {
    const { chain, wallet, owner } = setup({}, 3n * SOL_UNIT);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, chain.rpc, NOW);
    expect(names(review)).toEqual(['SetComputeUnitLimit', 'SetComputeUnitPrice', 'CreateIdempotent', 'Transfer', 'SyncNative', 'init_obligation_farms_for_reserve', 'refresh_reserve',
      'refresh_reserve', 'refresh_obligation', 'deposit_reserve_liquidity_and_obligation_collateral_v2', 'CloseAccount']);
    const ixs = instructionsOf(review);
    expect([ixs[6]!.accounts[0]!.pubkey, ixs[7]!.accounts[0]!.pubkey]).toEqual([USDC.reserve, SOL.reserve]);
    expect(ixs[8]!.accounts.map(a => a.pubkey)).toEqual([KAMINO_MAIN_MARKET.address, obligation, USDC.reserve]);
    expect(review.setup).toEqual([{ kind: 'FARM_USER_STATE', address: kaminoFarmUserStateAddress(SOL_FARM, obligation), lamports: mockedKaminoRent(920).toString(), recoverable: false }]);
    expect(review.position).toEqual({ kind: 'KAMINO_OBLIGATION', address: obligation, id: '0', created: false });
    expect(review.simulationResult.tokens[0]).toMatchObject({ role: 'WRAPPED_SOL', before: '0', after: '0', closed: false });
    const debit = BigInt(review.simulationResult.ownerLamportsBefore) - BigInt(review.simulationResult.ownerLamportsAfter);
    expect(debit).toBe(SOL_UNIT + mockedKaminoRent(920) + BigInt(review.estimatedFeeLamports));
    expect(view(review.before).deposits.map(d => d.reserve)).toEqual([USDC.reserve]);
    expect(view(review.after).deposits.map(d => d.reserve)).toEqual([USDC.reserve, SOL.reserve]);
    const before = chain.lamports(owner), { status } = await land(chain, wallet, review);
    expect(status.err).toBeNull();
    expect(before - chain.lamports(owner)).toBe(debit);
    expect(chain.account(chain.ata(owner, SOL.asset.mint))).toBeNull();
  });
  it('fits the largest Kamino transaction (first native SOL deposit of a new wallet) with room for Phantom\'s Lighthouse guard, which FloFi verifies and lands', async () => {
    const { chain, wallet, owner } = setup();
    const review = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, chain.rpc, NOW);
    expect(names(review)).toEqual(['SetComputeUnitLimit', 'SetComputeUnitPrice', 'CreateIdempotent', 'Transfer', 'SyncNative', 'init_user_metadata', 'init_obligation',
      'init_obligation_farms_for_reserve', 'refresh_reserve', 'refresh_obligation', 'deposit_reserve_liquidity_and_obligation_collateral_v2', 'CloseAccount']);
    expect(fromBase64(review.message).length + 65).toBeLessThanOrEqual(1232 - 96);
    expect(review.computeUnitLimit).toBeLessThan(KAMINO_LEND_MAINNET.maximumComputeUnits);
    const created = mockedKaminoRent(1032) + mockedKaminoRent(3344) + mockedKaminoRent(920);
    expect(BigInt(review.simulationResult.ownerLamportsBefore) - BigInt(review.simulationResult.ownerLamportsAfter)).toBe(SOL_UNIT + created + BigInt(review.estimatedFeeLamports));
    const guarded = applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n }, review.lookupTables);
    const signed = verifySignedSolanaLending(review, wallet.sign(guarded));
    expect(signed.walletGuard).toBeTruthy();
    expect(fromBase64(signed.transaction, 2048).length).toBeLessThanOrEqual(1232);
    await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }]);
    const status = (await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: { err: unknown }[] }).value[0]!;
    expect(status.err).toBeNull();
    expect(chain.obligation(kaminoObligationAddress(owner))!.deposits.map(d => d.reserve)).toEqual([SOL.reserve]);
    // A guard that fails (the owner must keep more SOL than it will) fails the whole transaction on chain.
    const second = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, chain.rpc, NOW);
    const failing = verifySignedSolanaLending(second, wallet.sign(applyMockedPhantomLighthouseGuards(second.unsignedTransaction, { lamportsAtLeast: 100n * SOL_UNIT }, second.lookupTables)));
    await chain.rpc('sendTransaction', [failing.transaction, { encoding: 'base64' }]);
    expect((await chain.rpc('getSignatureStatuses', [[failing.signature]]) as { value: { err: unknown }[] }).value[0]!.err).not.toBeNull();
  });
  it('refuses an insufficient balance, a deposit cap, a pre-existing wSOL account and an owner that is not a wallet', async () => {
    const { chain, owner } = setup();
    chain.fundToken(owner, USDC.asset.mint, 5n * USDC_UNIT);
    await expect(simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_BALANCE');
    await expect(simulateKaminoLending(workflow('supply', USDT, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_BALANCE');
    await expect(simulateKaminoLending(workflow('supply', SOL, 5n * SOL_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_BALANCE');
    chain.patchReserve(USDC.reserve, (_, dv) => dv.setBigUint64(5016, 1n, true));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_DEPOSIT_CAP_EXCEEDED');
    chain.fundToken(owner, SOL.asset.mint, 1n);
    await expect(simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_WRAPPED_SOL_ACCOUNT_PRESENT');
    const poor = setup({}, mockedKaminoRent(0) + 10_000n);
    poor.chain.fundToken(poor.owner, USDC.asset.mint, 100n * USDC_UNIT);
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), poor.owner, poor.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_SOL');
    const program = setup();
    program.chain.setAccount(program.owner, { lamports: SOL_UNIT, owner: KLEND, data: new Uint8Array(8) });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), program.owner, program.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_OWNER_NOT_WALLET');
  });
});

describe('Kamino Lend borrow', () => {
  it('borrows USDC against SOL collateral within FloFi\'s 2x margin, creating the destination ATA', async () => {
    const { chain, wallet, owner } = setup();
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    const review = await simulateKaminoLending(workflow('borrow', USDC, 100n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(names(review)).toEqual(['SetComputeUnitLimit', 'SetComputeUnitPrice', 'CreateIdempotent', 'refresh_reserve', 'refresh_reserve', 'refresh_obligation', 'borrow_obligation_liquidity_v2']);
    expect(review).toMatchObject({ simulatedAmount: '100000000', maximumSpend: '0', minimumReceive: '100000000', position: { address: obligation, created: false } });
    expect(review.setup).toEqual([{ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: chain.ata(owner, USDC.asset.mint), lamports: mockedKaminoRent(165).toString(), recoverable: true }]);
    expect(review.risk).toMatchObject({ model: 'KAMINO_LTV', applies: true, passed: true, liquidationBps: view(review.after).liquidationLtvBps });
    expect(review.risk.liquidationBps!).toBeGreaterThanOrEqual(7999); expect(review.risk.limitBps).toBe(Math.floor(review.risk.liquidationBps! / 2));
    expect(review.risk.measuredBps!).toBeGreaterThan(1300); expect(review.risk.measuredBps!).toBeLessThan(1500);
    expect(review.policy.accountRiskRules).toEqual([expect.objectContaining({ minimumHealthFactorNumerator: '2', minimumHealthFactorDenominator: '1', maximumLtvBps: review.risk.limitBps })]);
    expect(review.simulation.outputs[0]).toMatchObject({ minimum: { amount: '100000000' } });
    expect(view(review.after).borrows).toEqual([expect.objectContaining({ reserve: USDC.reserve, amount: '100000000', symbol: 'USDC' })]);
    const { status } = await land(chain, wallet, review);
    expect(status.err).toBeNull();
    expect(chain.tokenBalance(chain.ata(owner, USDC.asset.mint))).toBe(100n * USDC_UNIT);
  });
  it('borrows native SOL against USDC collateral and unwraps it to the owner', async () => {
    const { chain, wallet, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('borrow', SOL, 2n * SOL_UNIT), owner, chain.rpc, NOW);
    expect(names(review)).toEqual(['SetComputeUnitLimit', 'SetComputeUnitPrice', 'CreateIdempotent', 'SyncNative', 'refresh_reserve', 'refresh_reserve', 'refresh_obligation',
      'borrow_obligation_liquidity_v2', 'CloseAccount']);
    expect(BigInt(review.simulationResult.ownerLamportsAfter) - BigInt(review.simulationResult.ownerLamportsBefore)).toBe(2n * SOL_UNIT - BigInt(review.estimatedFeeLamports));
    const before = chain.lamports(owner);
    await land(chain, wallet, review);
    expect(chain.lamports(owner) - before).toBe(2n * SOL_UNIT - BigInt(review.estimatedFeeLamports));
  });
  it('refuses borrowing past the 2x margin, without collateral, without liquidity and above the reserve caps', async () => {
    const { chain, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    await expect(simulateKaminoLending(workflow('borrow', USDC, 300n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RISK_LIMIT_EXCEEDED');
    const empty = setup();
    await expect(simulateKaminoLending(workflow('borrow', USDC, USDC_UNIT), empty.owner, empty.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_NOT_FOUND');
    empty.chain.seedObligation(empty.owner, {});
    await expect(simulateKaminoLending(workflow('borrow', USDC, USDC_UNIT), empty.owner, empty.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_NO_COLLATERAL');
    chain.patchReserve(USDC.reserve, (_, dv) => dv.setBigUint64(224, 50n * USDC_UNIT, true));
    await expect(simulateKaminoLending(workflow('borrow', USDC, 100n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_LIQUIDITY');
    chain.patchReserve(USDT.reserve, (_, dv) => dv.setBigUint64(5024, 1n, true));
    await expect(simulateKaminoLending(workflow('borrow', USDT, 10n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_BORROW_CAP_EXCEEDED');
    const sol = setup();
    sol.chain.seedObligation(sol.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] });
    sol.chain.patchReserve(SOL.reserve, data => { data[5501] = 1; });
    await expect(simulateKaminoLending(workflow('borrow', SOL, SOL_UNIT), sol.owner, sol.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_UTILIZATION_CAP_EXCEEDED');
    sol.chain.patchReserve(SOL.reserve, (data, dv) => { data[5501] = 90; dv.setBigUint64(4896, 1n, true); });
    await expect(simulateKaminoLending(workflow('borrow', SOL, SOL_UNIT), sol.owner, sol.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_BORROW_FEE_UNSUPPORTED');
  });
});

describe('Kamino Lend repay', () => {
  it('repays an exact amount', async () => {
    const { chain, wallet, owner } = setup(), ata = chain.fundToken(owner, USDC.asset.mint, 60n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', USDC, 40n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(names(review).slice(2)).toEqual(['CreateIdempotent', 'refresh_reserve', 'refresh_reserve', 'refresh_obligation', 'repay_obligation_liquidity_v2']);
    expect(review).toMatchObject({ simulatedAmount: '40000000', maximumSpend: '40000000', minimumReceive: '0', risk: { applies: false } });
    expect(view(review.after).borrows[0]!.amount).toBe('60000000');
    await land(chain, wallet, review);
    expect(chain.tokenBalance(ata)).toBe(20n * USDC_UNIT);
    await expect(simulateKaminoLending(workflow('repay', USDC, 61n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_AMOUNT_EXCEEDS_DEBT');
    await expect(simulateKaminoLending(workflow('repay', USDT, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_NO_DEBT');
  });
  it('repays in full with the owner\'s ceiling as the amount (KLend settles min(ceiling, debt)), and the landed transaction absorbs interest accrued after Review', async () => {
    const { chain, wallet, owner } = setup({ accrueBeforeLandingBps: 10n }), ata = chain.fundToken(owner, USDC.asset.mint, 150n * USDC_UNIT);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('repay', USDC, 100_099_999n, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_REPAY_CEILING_BELOW_DEBT');
    const review = await simulateKaminoLending(workflow('repay', USDC, 101n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    // Not u64::MAX: the ceiling bounds what the program can take even if the owner's account holds more (contract §5 deviation, recorded).
    expect(Buffer.from(instructionsOf(review).at(-1)!.data).toString('hex')).toBe('74aed54cb435d290' + Buffer.from(new BigUint64Array([101n * USDC_UNIT]).buffer).toString('hex'));
    expect(review).toMatchObject({ mode: 'FULL', simulatedAmount: '100000000', maximumSpend: '101000000' });
    expect(view(review.after).borrows).toEqual([]);
    await land(chain, wallet, review);
    // Interest accrued between Review and landing (0.1%) is paid from the ceiling; the debt is gone.
    expect(150n * USDC_UNIT - chain.tokenBalance(ata)!).toBe(100_100_000n);
    expect(chain.obligation(obligation)!.borrows).toEqual([]);
    await expect(simulateKaminoLending(workflow('repay', USDC, 300n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_NO_DEBT');
  });
  it('repays native SOL in full: wraps the debt plus the accrual buffer, names the ceiling, repays the debt and unwraps the remainder', async () => {
    const { chain, wallet, owner } = setup({}, 4n * SOL_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }], borrows: [{ reserve: SOL.reserve, amount: SOL_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', SOL, 1_010_000_000n, 'FULL'), owner, chain.rpc, NOW);
    expect(names(review).slice(2, 5)).toEqual(['CreateIdempotent', 'Transfer', 'SyncNative']);
    expect(names(review).at(-1)).toBe('CloseAccount');
    // The wallet funds only what KLend can take (debt + max(10, 0.1%)); the repay instruction still names the owner's ceiling (KLend settles min).
    const u64 = (value: bigint) => Buffer.from(new BigUint64Array([value]).buffer).toString('hex');
    expect(Buffer.from(instructionsOf(review)[3]!.data).toString('hex')).toBe('02000000' + u64(1_001_000_000n));
    expect(Buffer.from(instructionsOf(review).at(-2)!.data).toString('hex')).toBe('74aed54cb435d290' + u64(1_010_000_000n));
    expect(review.maximumSpend).toBe('1010000000');
    expect(review.simulatedAmount).toBe(SOL_UNIT.toString());
    const before = chain.lamports(owner);
    await land(chain, wallet, review);
    expect(before - chain.lamports(owner)).toBe(SOL_UNIT + BigInt(review.estimatedFeeLamports));
    await expect(simulateKaminoLending(workflow('repay', SOL, 9n * SOL_UNIT, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_NO_DEBT');
  });
  it('needs a balance of the debt plus the accrual buffer for a FULL repay, not the whole ceiling', async () => {
    const short = setup();
    short.chain.fundToken(short.owner, USDC.asset.mint, 100_099_999n);
    short.chain.seedObligation(short.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('repay', USDC, 150n * USDC_UNIT, 'FULL'), short.owner, short.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_BALANCE');
    const { chain, wallet, owner } = setup(), ata = chain.fundToken(owner, USDC.asset.mint, 100_100_000n);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', USDC, 150n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    expect(review).toMatchObject({ simulatedAmount: '100000000', maximumSpend: '150000000' });
    expect((await land(chain, wallet, review)).status.err).toBeNull();
    expect(chain.tokenBalance(ata)).toBe(100_000n);
    expect(chain.obligation(obligation)!.borrows).toEqual([]);
  });
});

describe('Kamino Lend withdraw', () => {
  it('withdraws an exact amount (cTokens rounded up) and everything with u64::MAX when there is no debt', async () => {
    const { chain, wallet, owner } = setup();
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('withdraw', USDC, 400n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(names(review).slice(2)).toEqual(['CreateIdempotent', 'refresh_reserve', 'refresh_obligation', 'withdraw_obligation_collateral_and_redeem_reserve_collateral_v2']);
    expect(BigInt(review.simulatedAmount)).toBeGreaterThanOrEqual(400n * USDC_UNIT);
    expect(review).toMatchObject({ minimumReceive: '400000000', maximumSpend: '0', risk: { applies: false } });
    await land(chain, wallet, review);
    expect(chain.tokenBalance(chain.ata(owner, USDC.asset.mint))).toBe(BigInt(review.simulatedAmount));
    // FULL: the authored amount is the owner's expected minimum; a deposit worth less (here 599.999997 USDC after the cToken roundings) is refused.
    await expect(simulateKaminoLending(workflow('withdraw', USDC, 600n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_AMOUNT_EXCEEDS_DEPOSIT');
    const full = await simulateKaminoLending(workflow('withdraw', USDC, 599n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    expect(Buffer.from(instructionsOf(full).at(-1)!.data).toString('hex')).toBe('eb34779895c51407' + 'ff'.repeat(8));
    expect(BigInt(full.simulatedAmount)).toBeGreaterThanOrEqual(599n * USDC_UNIT);
    expect(full.minimumReceive).toBe('599000000');
    expect(view(full.after).deposits).toEqual([]);
    await land(chain, wallet, full);
    expect(chain.obligation(obligation)!.deposits).toEqual([]);
  });
  it('withdraws native SOL collateral with debt while the margin holds, and refuses past it, FULL with debt or beyond the deposit', async () => {
    const { chain, wallet, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('withdraw', SOL, 5n * SOL_UNIT), owner, chain.rpc, NOW);
    expect(names(review).slice(2, 4)).toEqual(['CreateIdempotent', 'SyncNative']);
    expect(review.risk).toMatchObject({ applies: true, passed: true });
    const before = chain.lamports(owner);
    await land(chain, wallet, review);
    expect(chain.lamports(owner) - before).toBe(BigInt(review.simulatedAmount) - BigInt(review.estimatedFeeLamports));
    await expect(simulateKaminoLending(workflow('withdraw', SOL, 3n * SOL_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RISK_LIMIT_EXCEEDED');
    await expect(simulateKaminoLending(workflow('withdraw', SOL, 5n * SOL_UNIT, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_FULL_WITHDRAW_WITH_DEBT');
    await expect(simulateKaminoLending(workflow('withdraw', SOL, 6n * SOL_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_AMOUNT_EXCEEDS_DEPOSIT');
    await expect(simulateKaminoLending(workflow('withdraw', USDT, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_NO_DEPOSIT');
  });
  it('withdraws all native SOL collateral of a debt-free obligation with u64::MAX', async () => {
    const { chain, wallet, owner } = setup();
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 2n * SOL_UNIT }] });
    const review = await simulateKaminoLending(workflow('withdraw', SOL, 2n * SOL_UNIT - 10n, 'FULL'), owner, chain.rpc, NOW);
    expect(BigInt(review.simulatedAmount)).toBeGreaterThanOrEqual(2n * SOL_UNIT - 10n); // two floor roundings (cTokens in, liquidity out)
    expect(review.minimumReceive).toBe((2n * SOL_UNIT - 10n).toString());
    const before = chain.lamports(owner);
    await land(chain, wallet, review);
    expect(chain.lamports(owner) - before).toBe(BigInt(review.simulatedAmount) - BigInt(review.estimatedFeeLamports));
    expect(chain.obligation(obligation)!.deposits).toEqual([]);
  });
  it('refuses a withdrawal larger than the reserve\'s available liquidity', async () => {
    const { chain, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: USDT.reserve, liquidity: 1_000n * USDC_UNIT }] });
    chain.patchReserve(USDT.reserve, (_, dv) => dv.setBigUint64(224, 10n * USDC_UNIT, true));
    await expect(simulateKaminoLending(workflow('withdraw', USDT, 100n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_LIQUIDITY');
  });
});

describe('Kamino Lend positions and markets', () => {
  it('refuses another wallet\'s obligation, a missing or foreign explicit position, and unsupported obligations', async () => {
    const { chain, owner } = setup(), other = createMockedSolanaWallet().owner;
    chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    const foreign = chain.seedObligation(other, { deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', foreign), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_NOT_OWNED');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', kaminoObligationAddress(owner, KAMINO_MAIN_MARKET.address, 3)), owner, chain.rpc, NOW))
      .rejects.toThrow('KAMINO_LEND_POSITION_NOT_FOUND');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', USDC.vaults.liquiditySupply), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_INVALID');
    for (const [input, label] of [[{ elevationGroup: 2 }, 'elevation group'], [{ referrer: other }, 'referrer'], [{ tag: 2 }, 'tag']] as const) {
      const c = setup(); c.chain.fundToken(c.owner, USDC.asset.mint, 10n * USDC_UNIT);
      const address = c.chain.seedObligation(c.owner, { ...input, id: 1, deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
      await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', address), c.owner, c.chain.rpc, NOW), label).rejects.toThrow(/KAMINO_LEND_OBLIGATION_UNSUPPORTED/);
    }
    // An explicit vanilla id other than 0 is managed and keeps its id.
    const v = setup(); v.chain.fundToken(v.owner, USDC.asset.mint, 10n * USDC_UNIT);
    const id2 = v.chain.seedObligation(v.owner, { id: 2, deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', id2), v.owner, v.chain.rpc, NOW)).resolves.toMatchObject({ position: { address: id2, id: '2', created: false } });
  });
  it('reads the pinned markets at one slot with on-chain rates, caps and closed notes', async () => {
    const { chain } = setup();
    const markets = await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW, { provenance: 'MOCKED' });
    expect(markets.map(m => [m.marketId, m.status])).toEqual([['kamino-main-sol', 'ACTIVE'], ['kamino-main-usdc', 'ACTIVE'], ['kamino-main-usdt', 'ACTIVE']]);
    for (const m of markets) {
      expect(m).toMatchObject({ protocol: 'kamino-lend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE', priceQuote: 'USD', provenance: 'MOCKED', incentives: 'NOT_INCLUDED',
        rewardsAprBps: null, collateralEligible: true, debt: null, liquidationMaxLimitBps: null, operations: ['supply', 'borrow', 'repay', 'withdraw'] });
      expect(m.notes).toContain('INCENTIVES_NOT_INCLUDED');
      expect(m.supplyAprBps! > 0 && m.borrowAprBps! > m.supplyAprBps!).toBe(true);
      expect(BigInt(m.totalSupply!) > BigInt(m.totalBorrow!) && BigInt(m.availableLiquidity!) > 0n).toBe(true);
    }
    expect(markets[0]).toMatchObject({ maxLtvBps: 7400, liquidationThresholdBps: 8000, borrowFactorPct: 125, price: expect.stringMatching(/^70\.\d{6}$/) });
    expect(markets[1]).toMatchObject({ maxLtvBps: 8000, liquidationThresholdBps: 9000, borrowFactorPct: 100 });
    chain.patchReserve(USDT.reserve, data => { data[4856] = 1; });
    chain.patchReserve(SOL.reserve, data => { data[4865] = 0; });
    const changed = await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW);
    expect(changed[2]).toMatchObject({ status: 'UNAVAILABLE', supplyAprBps: null, price: null, notes: ['RESERVE_NOT_ACTIVE'], provenance: 'PUBLIC_READ_ONLY' });
    expect(changed[0]).toMatchObject({ status: 'ACTIVE', supplyAprBps: null, borrowAprBps: null });
    expect(changed[0]!.notes).toContain('RATE_BASIS_UNSUPPORTED');
    chain.patchReserve(USDC.reserve, data => data.set(new Uint8Array(32).fill(7), 160));
    expect((await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW))[1]).toMatchObject({ status: 'UNAVAILABLE', notes: ['RESERVE_MISMATCH'] });
    chain.setMarket({ emergencyMode: true });
    expect((await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW)).every(m => m.status === 'UNAVAILABLE')).toBe(true);
    await expect(readKaminoMarkets(chain.rpc, JUPITER_LEND_MAINNET, NOW)).rejects.toThrow('KAMINO_LEND_PROTOCOL_MISMATCH');
  });
  it('discovers the owner\'s obligations by getProgramAccounts, falls back to vanilla PDAs (reported as partial) and shows elevation-group obligations read-only', async () => {
    const run = async (programAccounts: 'SERVED' | 'DENIED') => {
      const { chain, owner } = setup({ programAccounts }), skipped: { obligation: string; reason: string }[] = [];
      const a = chain.seedObligation(owner, { id: 0, deposits: [{ reserve: SOL.reserve, liquidity: 2n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 50n * USDC_UNIT }] });
      const b = chain.seedObligation(owner, { id: 3, deposits: [{ reserve: USDT.reserve, liquidity: 10n * USDC_UNIT }] });
      const e = chain.seedObligation(owner, { id: 1, elevationGroup: 1, deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
      const far = chain.seedObligation(owner, { id: 9, deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
      chain.seedObligation(createMockedSolanaWallet().owner, { deposits: [{ reserve: USDC.reserve, liquidity: USDC_UNIT }] });
      const views = await discoverKaminoPositions(chain.rpc, KAMINO_LEND_MAINNET, owner, { skipped });
      const until = (reserve: string) => { const { liquidity, config } = chain.reserve(reserve)!; return Number(liquidity.marketPriceLastUpdatedTs + config.tokenInfo.maxAgePriceSeconds); };
      return { views, skipped, a, b, e, far, until };
    };
    const served = await run('SERVED'), denied = await run('DENIED');
    expect(new Set(served.views.map(v => v.obligation))).toEqual(new Set([served.a, served.b, served.e, served.far]));
    expect(served.skipped).toEqual([]);
    // The allowlisted transport denies getProgramAccounts: only the vanilla ids 0..3 are covered, and the result says so.
    expect(new Set(denied.views.map(v => v.obligation))).toEqual(new Set([denied.a, denied.b, denied.e]));
    expect(denied.skipped).toEqual([{ obligation: '*', reason: 'DISCOVERY_VANILLA_IDS_ONLY' }]);
    const a = served.views.find(v => v.obligation === served.a)!;
    expect(a).toMatchObject({ source: 'CHAIN_RECOMPUTED', deposits: [{ reserve: SOL.reserve, priceValidUntil: served.until(SOL.reserve) }],
      borrows: [{ reserve: USDC.reserve, amount: '50000000', priceValidUntil: served.until(USDC.reserve) }] });
    expect(served.views.filter(v => kaminoObligationManageable(v)).map(v => v.obligation).sort()).toEqual([served.a, served.b, served.far].sort());
    // Elevation group 1 of the Main Market (85% / 92%, real fixture bytes) applies to the eMode obligation's deposits; it is display only.
    expect(served.views.find(v => v.obligation === served.e)).toMatchObject({ elevationGroup: 1, maxLtvBps: 8499, liquidationLtvBps: 9199, deposits: [{ reserve: USDC.reserve }] });
    const none = setup();
    expect(await discoverKaminoPositions(none.chain.rpc, KAMINO_LEND_MAINNET, none.owner)).toEqual([]);
    await expect(discoverKaminoPositions(none.chain.rpc, KAMINO_LEND_MAINNET, 'not-an-address')).rejects.toThrow('KAMINO_LEND_OWNER_INVALID');
  });
});

describe('Kamino Lend refusals: cluster, market, reserve, simulation, Review, replay and protocol isolation', () => {
  it('an RPC that cannot answer the cluster check is unavailability (RPC_UNAVAILABLE), never a wrong cluster', async () => {
    const c = setup();
    c.chain.fundToken(c.owner, USDC.asset.mint, 10n * USDC_UNIT);
    const limited: typeof c.chain.rpc = (method, params) => method === 'getGenesisHash' ? Promise.reject(new Error('SOLANA_RPC_RATE_LIMITED')) : c.chain.rpc(method, params);
    for (const read of [() => simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), c.owner, limited, NOW), () => readKaminoMarkets(limited, KAMINO_LEND_MAINNET, NOW),
      () => discoverKaminoPositions(limited, KAMINO_LEND_MAINNET, c.owner)]) {
      const error = await read().then(() => null, (e: unknown) => e as Error);
      expect(error?.message).toBe('KAMINO_LEND_RPC_UNAVAILABLE');
      expect((error?.cause as Error).message).toBe('SOLANA_RPC_RATE_LIMITED');
    }
  });
  it('reads more than 100 accounts in getMultipleAccounts batches of at most 100 (vanilla-id discovery fallback)', async () => {
    const c = setup({ programAccounts: 'DENIED' });
    const id120 = c.chain.seedObligation(c.owner, { id: 120, deposits: [{ reserve: USDC.reserve, liquidity: 5n * USDC_UNIT }] });
    const batches: { size: number; minContextSlot: unknown }[] = [];
    const rpc: typeof c.chain.rpc = (method, params) => {
      if (method === 'getMultipleAccounts') batches.push({ size: (params[0] as unknown[]).length, minContextSlot: (params[1] as { minContextSlot?: unknown }).minContextSlot });
      return c.chain.rpc(method, params);
    };
    const skipped: { obligation: string; reason: string }[] = [];
    const views = await discoverKaminoPositions(rpc, KAMINO_LEND_MAINNET, c.owner, { vanillaIds: 150, skipped });
    expect(views.map(v => v.obligation)).toEqual([id120]);
    expect(skipped).toEqual([{ obligation: '*', reason: 'DISCOVERY_VANILLA_IDS_ONLY' }]);
    // 150 derived ids: one request of 100 and one of 50 at or after the first batch's slot; the obligation, market and reserve then in one request.
    // With them the two other registered reserves, which only say what farm they have. Then what its rewards rest on, once the position is read: the clock, the three farms and this obligation's stake in each.
    expect(batches.map(b => b.size)).toEqual([100, 50, 5, 7]);
    expect(batches[0]!.minContextSlot).toBeUndefined();
    expect(batches[1]!.minContextSlot).toBe(c.chain.state.slot);
    expect(batches[2]!.minContextSlot).toBeUndefined();
  });
  it('states what the farms owe beside the obligation: also of a registered reserve it already left, and never at the cost of the position', async () => {
    const { chain, owner } = setup(), unix = 1_796_000_000, farmOf = (reserve: string) => chain.reserve(reserve)!.farmCollateral, paying = { mint: USDC.asset.mint, decimals: 6, unix };
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 2n * SOL_UNIT }] });
    chain.seedFarm(farmOf(SOL.reserve), obligation, { ...paying, unclaimed: 5n, stake: 1n }); chain.seedFarm(farmOf(USDT.reserve), obligation, paying);
    // It has no USDC any more, and 700 are still owed to it there.
    chain.seedFarm(farmOf(USDC.reserve), obligation, { ...paying, unclaimed: 700n });
    const [view] = await discoverKaminoPositions(chain.rpc, KAMINO_LEND_MAINNET, owner);
    expect(view!.deposits.map(deposit => deposit.reserve)).toEqual([SOL.reserve]); expect(view!.rewards).toMatchObject({ ok: true, observedAt: new Date(unix * 1_000).toISOString(), rewards: [{ mint: USDC.asset.mint, units: '705' }] });
    // One that owes it in another use now (USDC, supplied before and borrowed since), and one that only another obligation of the owner still uses.
    const second = chain.seedObligation(owner, { id: 1, deposits: [{ reserve: USDT.reserve, liquidity: 50n * USDC_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 5n * USDC_UNIT }] });
    for (const farm of [farmOf(SOL.reserve), farmOf(USDT.reserve)]) chain.seedFarm(farm, second, paying); chain.seedFarm(farmOf(USDC.reserve), second, { ...paying, unclaimed: 11n });
    for (const reserve of [SOL.reserve, USDC.reserve, USDT.reserve]) { const debt = chain.reserve(reserve)!.farmDebt; if (debt !== '11111111111111111111111111111111') for (const holder of [obligation, second]) chain.seedFarm(debt, holder, paying); }
    const owed = new Map((await discoverKaminoPositions(chain.rpc, KAMINO_LEND_MAINNET, owner)).map(item => [item.obligation, item.rewards]));
    expect(owed.get(second)).toMatchObject({ ok: true, rewards: [{ units: '11' }] }); expect(owed.get(obligation)).toMatchObject({ ok: true, rewards: [{ units: '705' }] });
    // A farm that never answers, or a read that already used its time: the position is there, and its rewards are unread.
    const hangs: SolanaRpc = (method, params) => method === 'getMultipleAccounts' && (params[0] as string[]).includes(SOLANA_CLOCK_SYSVAR) ? new Promise(() => undefined) : chain.rpc(method, params);
    for (const [rpc, options] of [[hangs, { rewardsBudgetMs: 20 }], [chain.rpc, { rewardsBy: 0 }]] as const) { const found = (await discoverKaminoPositions(rpc, KAMINO_LEND_MAINNET, owner, options)).find(item => item.obligation === obligation);
      expect(found!.rewards).toEqual({ ok: false, code: 'KAMINO_FARMS_UNAVAILABLE' }); }
  });
  it('refuses a wrong cluster, an emergency market, disabled borrowing, a reserve that differs from its pins or is not Active', async () => {
    const wrong = setup({ genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), wrong.owner, wrong.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_WRONG_CLUSTER');
    await expect(readKaminoMarkets(wrong.chain.rpc, KAMINO_LEND_MAINNET, NOW)).rejects.toThrow('KAMINO_LEND_WRONG_CLUSTER');
    await expect(discoverKaminoPositions(wrong.chain.rpc, KAMINO_LEND_MAINNET, wrong.owner)).rejects.toThrow('KAMINO_LEND_WRONG_CLUSTER');
    const { chain, owner } = setup();
    chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    chain.setMarket({ borrowDisabled: true });
    await expect(simulateKaminoLending(workflow('borrow', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_BORROW_DISABLED');
    chain.setMarket({ borrowDisabled: false, emergencyMode: true });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_MARKET_EMERGENCY_MODE');
    chain.setMarket({ emergencyMode: false });
    chain.patchReserve(USDC.reserve, data => { data[4856] = 2; });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RESERVE_NOT_ACTIVE');
    chain.patchReserve(USDC.reserve, data => { data[4856] = 0; data.set(new Uint8Array(32).fill(9), 2600); });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RESERVE_MISMATCH');
    const moved = setup(); moved.chain.fundToken(moved.owner, USDC.asset.mint, 10n * USDC_UNIT);
    moved.chain.setAccount(USDC.reserve, { ...moved.chain.account(USDC.reserve)!, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), moved.owner, moved.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RESERVE_MISMATCH');
    const table = setup(); table.chain.fundToken(table.owner, USDC.asset.mint, 10n * USDC_UNIT);
    const lut = table.chain.account(KAMINO_MAIN_MARKET.lookupTable)!;
    table.chain.setAccount(KAMINO_MAIN_MARKET.lookupTable, { ...lut, data: Uint8Array.from(lut.data, (b, i) => i >= 4 && i < 12 ? 0 : b) });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), table.owner, table.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_LOOKUP_TABLE_INACTIVE');
    table.chain.setAccount(KAMINO_MAIN_MARKET.lookupTable, { ...lut, owner: KLEND });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), table.owner, table.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_LOOKUP_TABLE_UNVERIFIED');
  });
  it('refuses a failed or tampered simulation', async () => {
    const fund = (c: ReturnType<typeof setup>) => { c.chain.fundToken(c.owner, USDC.asset.mint, 10n * USDC_UNIT); return c; };
    const failed = fund(setup({ failSimulation: true }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), failed.owner, failed.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATION_FAILED');
    const stale = fund(setup({ stalePriceReserves: [USDC.reserve] }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), stale.owner, stale.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATION_FAILED');
    const extra = fund(setup({ tamperSimulation: out => {
      const at = out.addresses.indexOf(extra.chain.ata(extra.owner, USDC.asset.mint)), account = out.accounts[at]!, data = Buffer.from((account.data as string[])[0]!, 'base64');
      data.writeBigUInt64LE(data.readBigUInt64LE(64) - 1n, 64); account.data = [data.toString('base64'), 'base64']; } }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), extra.owner, extra.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_AMOUNT_MISMATCH');
    const foreign = fund(setup({ tamperSimulation: out => { out.accounts[out.addresses.indexOf(USDC.reserve)]!.owner = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'; } }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), foreign.owner, foreign.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATION_INVALID');
    const gone = fund(setup({ tamperSimulation: out => { out.accounts[2] = null; } }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), gone.owner, gone.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_POSITION_MISMATCH');
    // The margin is re-checked on the simulated post-state: a collateral price that halves inside the simulation refuses the borrow.
    const halved = setup({ tamperSimulation: out => {
      const at = out.addresses.indexOf(SOL.reserve), account = out.accounts[at]!, data = Buffer.from((account.data as string[])[0]!, 'base64');
      const price = data.readBigUInt64LE(248) + (data.readBigUInt64LE(256) << 64n), half = price / 2n;
      data.writeBigUInt64LE(half & U64_MAX, 248); data.writeBigUInt64LE(half >> 64n, 256); account.data = [data.toString('base64'), 'base64']; } });
    halved.chain.seedObligation(halved.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    await expect(simulateKaminoLending(workflow('borrow', USDC, 200n * USDC_UNIT), halved.owner, halved.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_RISK_LIMIT_EXCEEDED');
    const noFee = fund(setup({ simulateWithoutFee: true }));
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), noFee.owner, noFee.chain.rpc, NOW)).resolves.toMatchObject({ simulatedAmount: '1000000' });
  });
  it('binds the Review: stale review, expired blockhash, changed node, other owner, tampered signature or bytes', async () => {
    const { chain, wallet, owner } = setup();
    chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW);
    expect(() => assertSolanaLendingReview(review, review.workflow, owner, chain.state.blockHeight, NOW + 61_000)).toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect(() => assertSolanaLendingReview(review, review.workflow, owner, review.lastValidBlockHeight - 20, NOW + 1_000)).toThrow('KAMINO_LEND_REVIEW_EXPIRED');
    expect(() => assertSolanaLendingReview(review, workflow('supply', USDC, 2n * USDC_UNIT), owner, chain.state.blockHeight, NOW + 1_000)).toThrow('KAMINO_LEND_SEMANTIC_REVISION_CHANGED');
    expect(() => assertSolanaLendingReview(review, review.workflow, createMockedSolanaWallet().owner, chain.state.blockHeight, NOW + 1_000)).toThrow('KAMINO_LEND_WRONG_OWNER');
    expect(() => assertSolanaLendingReview({ ...review, simulatedAmount: '1' }, review.workflow, owner, chain.state.blockHeight, NOW + 1_000)).toThrow('KAMINO_LEND_AUTHORIZATION_INVALID');
    const signed = wallet.sign(review.unsignedTransaction), bytes = fromBase64(signed, 2048);
    const flipped = Uint8Array.from(bytes, (b, i) => i === bytes.length - 3 ? b ^ 1 : b);
    expect(() => verifySignedSolanaLending(review, toBase64(flipped))).toThrow(/KAMINO_LEND_(TRANSACTION_CHANGED|SIGNATURE_INVALID)/);
    expect(() => verifySignedSolanaLending(review, createMockedSolanaWallet().sign(review.unsignedTransaction))).toThrow('KAMINO_LEND_SIGNATURE_INVALID');
    // Past the blockhash's last valid height the cluster refuses the reviewed bytes (nothing is resent by FloFi).
    chain.advance(200);
    await expect(chain.rpc('sendTransaction', [verifySignedSolanaLending(review, signed).transaction, { encoding: 'base64' }])).rejects.toThrow('Blockhash not found');
  });
  it('lands a signed transaction once: a duplicate submission is the same signature and changes nothing', async () => {
    const { chain, wallet, owner } = setup(), ata = chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, 3n * USDC_UNIT), owner, chain.rpc, NOW);
    // KLend takes ceil(floor(amount x supply / total) x total / supply): here one base unit less than the amount, which the Review states exactly.
    expect(review).toMatchObject({ simulatedAmount: '2999999', maximumSpend: '3000000' });
    const { signed } = await land(chain, wallet, review);
    const deposited = chain.obligation(review.position.address!)!.deposits[0]!.depositedAmount;
    expect(await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).toBe(signed.signature);
    expect([chain.tokenBalance(ata), chain.obligation(review.position.address!)!.deposits[0]!.depositedAmount, chain.state.transactions.size]).toEqual([7_000_001n, deposited, 1]);
    // The Review is single-use: the same node now needs a new Review (the obligation exists, so no init instructions).
    expect(names(await simulateKaminoLending(workflow('supply', USDC, 3n * USDC_UNIT), owner, chain.rpc, NOW))).not.toContain('init_obligation');
  });
  it('keeps the protocols isolated: a Jupiter Lend node, a Jupiter market under Kamino and a composed workflow are refused', async () => {
    const { chain, owner } = setup();
    const jupiter: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('n', { chain: CHAIN,
      protocol: 'jupiter-lend', operation: 'supply', market: JUPITER_LEND_MAINNET.markets[1]!.address, asset: { mint: USDC.asset.mint, decimals: 6, program: 'spl-token' },
      amount: '1000000', mode: 'EXACT', position: 'DEFAULT' })] };
    await expect(simulateKaminoLending(jupiter, owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_PROTOCOL_MISMATCH');
    const crossed: SemanticWorkflow = { ...jupiter, nodes: [createSolanaLendingNode('n', { chain: CHAIN, protocol: 'kamino-lend', operation: 'supply',
      market: JUPITER_LEND_MAINNET.markets[1]!.address, asset: { mint: USDC.asset.mint, decimals: 6, program: 'spl-token' }, amount: '1000000', mode: 'EXACT', position: 'DEFAULT' })] };
    await expect(simulateKaminoLending(crossed, owner, chain.rpc, NOW)).rejects.toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    const two = workflow('supply', USDC, USDC_UNIT);
    await expect(simulateKaminoLending({ ...two, nodes: [two.nodes[0]!, { ...two.nodes[0]!, nodeId: 'node-002' }] }, owner, chain.rpc, NOW)).rejects.toThrow('SOLANA_LENDING_ISOLATED_ONLY');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), 'not-a-wallet', chain.rpc, NOW)).rejects.toThrow('SOLANA_LENDING_OWNER_REQUIRED');
    expect(U64_MAX).toBe(18_446_744_073_709_551_615n);
  });
});

describe('MOCKED Kamino lifecycle for the executor and reconciler', () => {
  it('reports a transaction that landed although the send answer was lost, and finality only after the confirmation delay', async () => {
    const { chain, wallet, owner } = setup({ send: 'RPC_ERROR_AFTER_LANDING', confirmationDelay: 2 }), ata = chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, 2n * USDC_UNIT), owner, chain.rpc, NOW);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    await expect(chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).rejects.toThrow('Request timed out');
    const status = (await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: { err: unknown; confirmationStatus: string }[] }).value[0]!;
    expect(status).toMatchObject({ err: null, confirmationStatus: 'confirmed' });
    expect(await chain.rpc('getTransaction', [signed.signature, { encoding: 'base64', maxSupportedTransactionVersion: 0 }])).toBeNull();
    chain.advance(2);
    const tx = await chain.rpc('getTransaction', [signed.signature, { encoding: 'base64', maxSupportedTransactionVersion: 0 }]) as { meta: { err: unknown; fee: number } };
    expect(tx.meta).toMatchObject({ err: null, fee: Number(review.estimatedFeeLamports) });
    expect(chain.tokenBalance(ata)).toBe(8n * USDC_UNIT);
    const after = await readKaminoPositionAfter(chain.rpc, review, chain.state.slot);
    expect(after.deposits.map(d => d.reserve)).toEqual([USDC.reserve]);
    await expect(readKaminoPositionAfter(chain.rpc, review, chain.state.slot + 1_000)).rejects.toThrow('KAMINO_LEND_RPC_UNAVAILABLE');
    await expect(readKaminoPositionAfter(chain.rpc, { ...review, protocol: 'jupiter-lend' }, chain.state.slot)).rejects.toThrow('KAMINO_LEND_PROTOCOL_MISMATCH');
  });
  it('drops a transaction without landing it: no state change, no status', async () => {
    const { chain, wallet, owner } = setup({ send: 'DROPPED' }), ata = chain.fundToken(owner, USDC.asset.mint, 10n * USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, 2n * USDC_UNIT), owner, chain.rpc, NOW);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    expect(await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).toBe(signed.signature);
    expect((await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: unknown[] }).value[0]).toBeNull();
    expect([chain.tokenBalance(ata), chain.obligation(review.position.address!), chain.state.sent.length]).toEqual([10n * USDC_UNIT, null, 1]);
    const after = await readKaminoPositionAfter(chain.rpc, review, chain.state.slot);
    expect(after).toMatchObject({ exists: false, deposits: [] });
  });
  it('pays exactly an EXACT repay even when interest accrued between Review and landing, and the reconciled view shows the remaining debt', async () => {
    const { chain, wallet, owner } = setup({ accrueBeforeLandingBps: 100n }), ata = chain.fundToken(owner, USDC.asset.mint, 60n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', USDC, 50n * USDC_UNIT), owner, chain.rpc, NOW);
    await land(chain, wallet, review);
    expect(chain.tokenBalance(ata)).toBe(10n * USDC_UNIT);
    const after = await readKaminoPositionAfter(chain.rpc, review, chain.state.slot);
    expect(after.borrows[0]!.amount).toBe('51000000');
    expect(BigInt(after.borrows[0]!.amount)).toBeGreaterThan(BigInt(view(review.after).borrows[0]!.amount));
  });
  it('answers only the allowlisted read methods and honours minContextSlot', async () => {
    const { chain, owner } = setup();
    await expect(chain.rpc('requestAirdrop', [owner, 1])).rejects.toThrow('SOLANA_RPC_METHOD_DENIED');
    await expect(chain.rpc('getAccountInfo', [owner, { encoding: 'base64', minContextSlot: chain.state.slot + 5 }])).rejects.toThrow('Minimum context slot');
    expect(await chain.rpc('getAccountInfo', [KAMINO_MAIN_MARKET.address, { encoding: 'base64' }])).toMatchObject({ value: { owner: KLEND, space: 4664 } });
    expect(await chain.rpc('getMinimumBalanceForRentExemption', [165])).toBe(1_488_440); // (128 + 165) x 5,080: the live 2026-11 rate
    expect(U64_MAX).toBe(18_446_744_073_709_551_615n);
  });
});
