// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createSolanaLendingNode, type SemanticWorkflow, type SolanaLendingAmountMode, type SolanaLendingOperation } from '@defi-workflow-engine/workflow-contracts';
import { KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, type KaminoReserveMarket } from '@defi-workflow-engine/action-registry';
import { publicKeyBytes } from '../src/solana.js';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { assertSolanaLendingReview, verifySignedSolanaLending, type KaminoObligationView, type SolanaLendingReview } from '../src/solana-lending.js';
import { kaminoFarmUserStateAddress, kaminoFreeLiquidity, kaminoObligationAddress, kaminoReserveTotalSupplySf, kaminoUserMetadataAddress, readKaminoMarkets,
  readKaminoPositionAfter, simulateKaminoLending } from '../src/kamino-lend.js';
import { createMockedKaminoChain, mockedKaminoRent, type MockedKaminoOptions } from '../src/kamino-lend-mock.js';

/**
 * MOCKED engine certification of the Review against shared-state drift: other users' activity between FloFi's read and its simulation, interest that
 * refresh_reserve accrues, KLend's own rounding, pre-funded PDAs, DEFAULT resolution and the withdraw queue. In process; nothing reaches a network.
 */
const NOW = Date.parse('2026-11-29T04:00:00.000Z'), CHAIN = KAMINO_LEND_MAINNET.chain, KLEND = KAMINO_LEND_PROGRAM.klend, SYSTEM = '11111111111111111111111111111111';
const pins = KAMINO_LEND_MAINNET.markets.filter((m): m is KaminoReserveMarket => m.product === 'KAMINO_RESERVE');
const SOL = pins.find(m => m.asset.symbol === 'SOL')!, USDC = pins.find(m => m.asset.symbol === 'USDC')!, USDT = pins.find(m => m.asset.symbol === 'USDT')!;
const USDC_FARM = 'JAvnB9AKtgPsTEoKmn24Bq64UMoYcrtWtq42HHBdsPkh', SOL_FARM = '955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX';
const USDC_UNIT = 1_000_000n, SOL_UNIT = 1_000_000_000n, U64_MAX = (1n << 64n) - 1n, ONE = 1n << 60n;
function workflow(operation: SolanaLendingOperation, market: KaminoReserveMarket, amount: bigint, mode: SolanaLendingAmountMode = 'EXACT', position = 'DEFAULT'): SemanticWorkflow {
  return { schemaVersion: '1.0.0', workflowId: 'workflow-kamino', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: CHAIN, protocol: 'kamino-lend',
    operation, market: market.address, asset: { mint: market.asset.mint, decimals: market.asset.decimals, program: 'spl-token' }, amount: amount.toString(), mode, position })] };
}
function setup(options: MockedKaminoOptions = {}, lamports = 5n * SOL_UNIT) {
  const hooks: ((simulation: number) => void)[] = [];
  const chain = createMockedKaminoChain({ ...options, beforeSimulate: n => hooks.forEach(hook => hook(n)) }), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, lamports);
  return { chain, wallet, owner: wallet.owner, hooks };
}
type Chain = ReturnType<typeof createMockedKaminoChain>;
async function land(chain: Chain, wallet: ReturnType<typeof createMockedSolanaWallet>, review: SolanaLendingReview) {
  assertSolanaLendingReview(review, review.workflow, wallet.owner, chain.state.blockHeight, NOW + 1_000);
  const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
  await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]);
  return (await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: { err: unknown }[] }).value[0]!;
}
const view = (v: SolanaLendingReview['after']) => v as KaminoObligationView;
const names = (review: SolanaLendingReview) => review.instructions.map(ix => ix.name);
type Simulated = { addresses: readonly string[]; accounts: (Record<string, unknown> | null)[] };
/** Edit one simulated post-state's bytes (an adversarial RPC). */
function patch(out: Simulated, address: string, edit: (data: Buffer) => void) {
  const account = out.accounts[out.addresses.indexOf(address)]!, data = Buffer.from((account.data as string[])[0]!, 'base64');
  edit(data); account.data = [data.toString('base64'), 'base64'];
}
const writeU128 = (d: Buffer, at: number, v: bigint) => { d.writeBigUInt64LE(v & U64_MAX, at); d.writeBigUInt64LE(v >> 64n, at + 8); };
const readU128 = (d: Buffer, at: number) => d.readBigUInt64LE(at) + (d.readBigUInt64LE(at + 8) << 64n);
const dust = (lamports: bigint) => ({ lamports, owner: SYSTEM, data: new Uint8Array() });

describe('Kamino Review under other users\' activity between the read and the simulation', () => {
  /** Another user deposits into and borrows from the action reserve after FloFi's read, before both the compute probe and the final simulation. */
  const busy = (c: ReturnType<typeof setup>, reserve: string, unit: bigint) => c.hooks.push(n => c.chain.thirdParty(reserve, { deposit: 5n * unit * BigInt(n), borrow: 2n * unit }));
  it('supplies USDC (PoC A): the reviewed amount is the owner\'s own debit, not the shared reserve\'s total', async () => {
    const c = setup(), ata = c.chain.fundToken(c.owner, USDC.asset.mint, 100n * USDC_UNIT);
    busy(c, USDC.reserve, USDC_UNIT);
    const review = await simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), c.owner, c.chain.rpc, NOW);
    const spent = BigInt(review.simulatedAmount);
    expect(spent === 10n * USDC_UNIT || spent === 10n * USDC_UNIT - 1n).toBe(true);
    expect(review.simulationResult.tokens[0]).toMatchObject({ before: '100000000', after: (100n * USDC_UNIT - spent).toString() });
    c.chain.thirdParty(USDC.reserve, { deposit: 7n * USDC_UNIT, borrow: USDC_UNIT });
    expect((await land(c.chain, c.wallet, review)).err).toBeNull();
    expect(c.chain.tokenBalance(ata)).toBe(100n * USDC_UNIT - spent);
  });
  it('supplies native SOL with and without the simulator debiting the fee: the obligation\'s exact change selects the one consistent reading', async () => {
    for (const simulateWithoutFee of [false, true]) {
      const c = setup({ simulateWithoutFee }, 4n * SOL_UNIT);
      c.chain.seedObligation(c.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
      busy(c, SOL.reserve, SOL_UNIT);
      const review = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), c.owner, c.chain.rpc, NOW);
      const spent = BigInt(review.simulatedAmount), rent = mockedKaminoRent(920), fee = BigInt(review.estimatedFeeLamports);
      expect(spent === SOL_UNIT || spent === SOL_UNIT - 1n).toBe(true);
      const debit = BigInt(review.simulationResult.ownerLamportsBefore) - BigInt(review.simulationResult.ownerLamportsAfter);
      expect(debit).toBe(spent + rent + (simulateWithoutFee ? 0n : fee));
      const before = c.chain.lamports(c.owner);
      expect((await land(c.chain, c.wallet, review)).err).toBeNull();
      expect(before - c.chain.lamports(c.owner)).toBe(spent + rent + fee);
    }
  });
  it('borrows, repays exactly and withdraws exactly while the reserve moves under them', async () => {
    const c = setup(), ata = c.chain.fundToken(c.owner, USDC.asset.mint, 100n * USDC_UNIT);
    c.chain.seedObligation(c.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }, { reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }],
      borrows: [{ reserve: USDT.reserve, amount: 50n * USDC_UNIT }] });
    busy(c, USDC.reserve, USDC_UNIT); busy(c, USDT.reserve, USDC_UNIT);
    const borrow = await simulateKaminoLending(workflow('borrow', USDT, 20n * USDC_UNIT), c.owner, c.chain.rpc, NOW);
    expect(borrow).toMatchObject({ simulatedAmount: '20000000', minimumReceive: '20000000' });
    expect(view(borrow.after).borrows).toEqual([expect.objectContaining({ reserve: USDT.reserve, amount: '70000000' })]);
    expect((await land(c.chain, c.wallet, borrow)).err).toBeNull();
    c.chain.fundToken(c.owner, USDT.asset.mint, 30n * USDC_UNIT);
    const repay = await simulateKaminoLending(workflow('repay', USDT, 30n * USDC_UNIT), c.owner, c.chain.rpc, NOW);
    expect(repay.simulatedAmount).toBe('30000000');
    expect(view(repay.after).borrows[0]!.amount).toBe('40000000');
    expect((await land(c.chain, c.wallet, repay)).err).toBeNull();
    const withdraw = await simulateKaminoLending(workflow('withdraw', USDC, 400n * USDC_UNIT), c.owner, c.chain.rpc, NOW);
    expect(BigInt(withdraw.simulatedAmount)).toBeGreaterThanOrEqual(400n * USDC_UNIT);
    expect(withdraw.risk).toMatchObject({ applies: true, passed: true });
    expect((await land(c.chain, c.wallet, withdraw)).err).toBeNull();
    expect(c.chain.tokenBalance(ata)).toBe(100n * USDC_UNIT + BigInt(withdraw.simulatedAmount));
  });
});

describe('Kamino Review: the simulated obligation must change by exactly the reviewed amount', () => {
  const tampered = (edit: (out: Simulated, obligation: string, owner: string) => void) => {
    let obligation = '', owner = '';
    const c = setup({ tamperSimulation: out => edit(out, obligation, owner) });
    owner = c.owner;
    return { ...c, bind: (address: string) => { obligation = address; } };
  };
  const borrowAt = (k: number) => 1208 + 200 * k + 88, depositAt = (k: number) => 96 + 136 * k + 32;
  it('refuses an EXACT repay whose simulated debt did not fall (PoC E), and a borrow whose debt rose by more than the amount', async () => {
    const repay = tampered((out, obligation) => patch(out, obligation, d => writeU128(d, borrowAt(0), 100n * USDC_UNIT << 60n)));
    repay.chain.fundToken(repay.owner, USDC.asset.mint, 60n * USDC_UNIT);
    repay.bind(repay.chain.seedObligation(repay.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] }));
    await expect(simulateKaminoLending(workflow('repay', USDC, 40n * USDC_UNIT), repay.owner, repay.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_POSITION_MISMATCH');
    const borrow = tampered((out, obligation) => patch(out, obligation, d => writeU128(d, borrowAt(0), readU128(d, borrowAt(0)) * 2n)));
    borrow.bind(borrow.chain.seedObligation(borrow.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] }));
    await expect(simulateKaminoLending(workflow('borrow', USDC, 100n * USDC_UNIT), borrow.owner, borrow.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_POSITION_MISMATCH');
  });
  it('refuses a supply whose minted cTokens disagree with the reserve\'s exchange rate, and a FULL repay that leaves debt below the ceiling', async () => {
    const supply = tampered((out, obligation) => patch(out, obligation, d => d.writeBigUInt64LE(d.readBigUInt64LE(depositAt(0)) + 1_000_000n, depositAt(0))));
    supply.chain.fundToken(supply.owner, USDC.asset.mint, 100n * USDC_UNIT);
    supply.bind(supply.chain.seedObligation(supply.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] }));
    await expect(simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), supply.owner, supply.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_AMOUNT_MISMATCH');
    const full = tampered((out, obligation) => patch(out, obligation, d => {
      d.set(publicKeyBytes(USDC.reserve), 1208); writeU128(d, borrowAt(0), 1n); }));
    full.chain.fundToken(full.owner, USDC.asset.mint, 150n * USDC_UNIT);
    full.bind(full.chain.seedObligation(full.owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] }));
    await expect(simulateKaminoLending(workflow('repay', USDC, 101n * USDC_UNIT, 'FULL'), full.owner, full.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_POSITION_MISMATCH');
  });
  it('refuses a withdraw that burned other cTokens than reviewed, or credited more than the burned cTokens redeem for', async () => {
    const burn = tampered((out, obligation) => patch(out, obligation, d => d.writeBigUInt64LE(d.readBigUInt64LE(depositAt(0)) + 1n, depositAt(0))));
    burn.bind(burn.chain.seedObligation(burn.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] }));
    await expect(simulateKaminoLending(workflow('withdraw', USDC, 400n * USDC_UNIT), burn.owner, burn.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_POSITION_MISMATCH');
    const credit = tampered((out, _obligation, owner) => patch(out, credit.chain.ata(owner, USDC.asset.mint), d => d.writeBigUInt64LE(d.readBigUInt64LE(64) + 1_000n, 64)));
    credit.bind(credit.chain.seedObligation(credit.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] }));
    await expect(simulateKaminoLending(workflow('withdraw', USDC, 400n * USDC_UNIT), credit.owner, credit.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_AMOUNT_MISMATCH');
  });
});
describe('Kamino pre-funded PDAs (anyone can send lamports to a derivable address) never block the owner', () => {
  it('creates user metadata, obligation and farm user state over pre-funded addresses, paying only the shortfall (PoC B)', async () => {
    const { chain, wallet, owner } = setup(), ata = chain.fundToken(owner, USDC.asset.mint, 100n * USDC_UNIT);
    const obligation = kaminoObligationAddress(owner), metadata = kaminoUserMetadataAddress(owner), farm = kaminoFarmUserStateAddress(USDC_FARM, obligation);
    chain.setAccount(metadata, dust(1_000_000n)); chain.setAccount(obligation, dust(30_000_000n)); chain.setAccount(farm, dust(mockedKaminoRent(0)));
    const review = await simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(names(review)).toContain('init_obligation');
    expect(review.position).toMatchObject({ address: obligation, id: '0', created: true });
    // `lamports` is each account's rent-exempt balance; the owner pays the shortfall only (none for the obligation, funded above its rent).
    expect(review.setup).toEqual([{ kind: 'USER_METADATA', address: metadata, lamports: mockedKaminoRent(1032).toString(), recoverable: false },
      { kind: 'OBLIGATION', address: obligation, lamports: mockedKaminoRent(3344).toString(), recoverable: false },
      { kind: 'FARM_USER_STATE', address: farm, lamports: mockedKaminoRent(920).toString(), recoverable: false }]);
    const paid = mockedKaminoRent(1032) - 1_000_000n + mockedKaminoRent(920) - mockedKaminoRent(0);
    expect(review.accountCreationLamports).toBe(paid.toString());
    expect(BigInt(review.simulationResult.ownerLamportsBefore) - BigInt(review.simulationResult.ownerLamportsAfter)).toBe(paid + BigInt(review.estimatedFeeLamports));
    expect((await land(chain, wallet, review)).err).toBeNull();
    expect(chain.account(obligation)).toMatchObject({ owner: KLEND, lamports: 30_000_000n });
    expect([chain.lamports(metadata), chain.lamports(farm)]).toEqual([mockedKaminoRent(1032), mockedKaminoRent(920)]);
    expect(chain.tokenBalance(ata)).toBe(100n * USDC_UNIT - BigInt(review.simulatedAmount));
    // A pre-funded address is not a position: an explicit one, or a DEFAULT borrow with nothing else, is not found.
    const other = setup(); const empty = kaminoObligationAddress(other.owner);
    other.chain.setAccount(empty, dust(5_000_000n));
    await expect(simulateKaminoLending(workflow('borrow', USDC, USDC_UNIT), other.owner, other.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_NOT_FOUND');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', empty), other.owner, other.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_NOT_FOUND');
  });
  it('creates the destination ATA over a pre-funded address, and wraps SOL through a pre-funded wSOL address (its lamports return to the owner)', async () => {
    const { chain, wallet, owner } = setup(), usdcAta = chain.ata(owner, USDC.asset.mint);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    chain.setAccount(usdcAta, dust(1_000_000n));
    const borrow = await simulateKaminoLending(workflow('borrow', USDC, 100n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(borrow.setup).toEqual([{ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: usdcAta, lamports: mockedKaminoRent(165).toString(), recoverable: true }]);
    expect(borrow.accountCreationLamports).toBe((mockedKaminoRent(165) - 1_000_000n).toString());
    expect((await land(chain, wallet, borrow)).err).toBeNull();
    expect(chain.tokenBalance(usdcAta)).toBe(100n * USDC_UNIT);
    const sol = setup(), wsol = sol.chain.ata(sol.owner, SOL.asset.mint), funded = 2_000_000n;
    sol.chain.seedObligation(sol.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
    sol.chain.setAccount(wsol, dust(funded));
    const supply = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), sol.owner, sol.chain.rpc, NOW);
    const rent = mockedKaminoRent(920), fee = BigInt(supply.estimatedFeeLamports), spent = BigInt(supply.simulatedAmount);
    expect(spent === SOL_UNIT || spent === SOL_UNIT - 1n).toBe(true);
    expect(supply.setup.map(s => s.kind)).toEqual(['FARM_USER_STATE']);
    const before = sol.chain.lamports(sol.owner);
    expect((await land(sol.chain, sol.wallet, supply)).err).toBeNull();
    expect(before - sol.chain.lamports(sol.owner)).toBe(spent + rent + fee - funded);
    expect(sol.chain.account(wsol)).toBeNull();
    expect(sol.chain.obligation(kaminoObligationAddress(sol.owner))!.deposits.map(d => d.reserve)).toEqual([USDC.reserve, SOL.reserve]);
    void SOL_FARM;
  });
});

describe('Kamino SOL through an existing empty wSOL account (as Jupiter Lend accepts it)', () => {
  it('wraps into it and closes it, returning its rent to the owner, for supply and withdraw; a wSOL balance is never touched', async () => {
    const { chain, wallet, owner } = setup(), wsol = chain.fundToken(owner, SOL.asset.mint, 0n), held = chain.lamports(wsol);
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
    const supply = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, chain.rpc, NOW);
    expect(names(supply).slice(2, 5)).toEqual(['CreateIdempotent', 'Transfer', 'SyncNative']);
    expect(names(supply).at(-1)).toBe('CloseAccount');
    expect(supply.simulationResult.tokens).toEqual([{ account: wsol, mint: SOL.asset.mint, decimals: 9, role: 'WRAPPED_SOL', before: '0', after: '0', closed: true }]);
    expect(supply.setup.map(s => s.address)).not.toContain(wsol);
    const spent = BigInt(supply.simulatedAmount), before = chain.lamports(owner);
    expect(spent === SOL_UNIT || spent === SOL_UNIT - 1n).toBe(true);
    expect((await land(chain, wallet, supply)).err).toBeNull();
    // The owner spends the deposit, the fee and the farm state's rent, and gets the existing account's rent back when it closes.
    expect(before - chain.lamports(owner)).toBe(spent + BigInt(supply.estimatedFeeLamports) + BigInt(supply.accountCreationLamports) - held);
    expect(chain.account(wsol)).toBeNull();
    chain.fundToken(owner, SOL.asset.mint, 0n);
    const withdraw = await simulateKaminoLending(workflow('withdraw', SOL, SOL_UNIT / 2n), owner, chain.rpc, NOW);
    expect(withdraw.simulationResult.tokens[0]).toMatchObject({ account: wsol, before: '0', after: '0', closed: true });
    const ahead = chain.lamports(owner);
    expect((await land(chain, wallet, withdraw)).err).toBeNull();
    expect(chain.lamports(owner) - ahead).toBe(BigInt(withdraw.simulatedAmount) - BigInt(withdraw.estimatedFeeLamports) + held);
    expect(chain.account(wsol)).toBeNull();
    // One wrapped lamport is the owner's own wSOL: closing the account would unwrap it, so it is refused for every operation.
    chain.fundToken(owner, SOL.asset.mint, 1n);
    for (const op of ['supply', 'withdraw'] as const)
      await expect(simulateKaminoLending(workflow(op, SOL, SOL_UNIT / 4n), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_WRAPPED_SOL_ACCOUNT_PRESENT');
  });
  it('reports the closed temporary wSOL account as simulation does on mainnet (a lamport-free System account) and still proves the amount', async () => {
    const { chain, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
    const wsol = chain.ata(owner, SOL.asset.mint);
    let posted: unknown = undefined;
    const spy: typeof chain.rpc = async (method, params) => {
      const result = await chain.rpc(method, params);
      if (method === 'simulateTransaction') { const v = (result as { value: { accounts: unknown[] } }).value; posted = v.accounts[1]; }
      return result;
    };
    const review = await simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), owner, spy, NOW);
    expect(posted).toEqual({ lamports: 0, owner: SYSTEM, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 });
    expect(review.simulationResult.tokens).toEqual([expect.objectContaining({ account: wsol, before: '0', after: '0', closed: false })]);
    // An account still there after the transaction (not closed) is a mismatch, never read as closed.
    const left = setup({ tamperSimulation: out => { out.accounts[1] = { lamports: 1, owner: SYSTEM, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 }; } });
    left.chain.seedObligation(left.owner, { deposits: [{ reserve: USDC.reserve, liquidity: 500n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', SOL, SOL_UNIT), left.owner, left.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_SIMULATED_AMOUNT_MISMATCH');
  });
});

describe('Kamino market reads offer borrow only where Simulate accepts one', () => {
  it('removes borrow with a closed note when the reserve charges an origination fee or its utilization block is reached', async () => {
    const { chain, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    const usdcOf = async () => (await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW, { provenance: 'MOCKED' })).find(m => m.marketId === 'kamino-main-usdc')!;
    expect((await usdcOf()).operations).toContain('borrow');
    chain.patchReserve(USDC.reserve, (_, dv) => dv.setBigUint64(4896, 1n, true));
    expect(await usdcOf()).toMatchObject({ status: 'ACTIVE', operations: ['supply', 'repay', 'withdraw'] });
    expect((await usdcOf()).notes).toContain('BORROW_FEE_UNSUPPORTED');
    await expect(simulateKaminoLending(workflow('borrow', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_BORROW_FEE_UNSUPPORTED');
    chain.patchReserve(USDC.reserve, (_, dv) => dv.setBigUint64(4896, 0n, true));
    // A utilization block at or below the current utilization: no amount can be borrowed (Simulate refuses even one base unit).
    const utilization = (await usdcOf()).utilizationBps!;
    chain.patchReserve(USDC.reserve, d => { d[5501] = Math.floor(utilization / 100); });
    expect((await usdcOf()).operations).not.toContain('borrow');
    expect((await usdcOf()).notes).toContain('UTILIZATION_BORROW_BLOCKED');
    await expect(simulateKaminoLending(workflow('borrow', USDC, 1n), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_UTILIZATION_CAP_EXCEEDED');
    chain.patchReserve(USDC.reserve, d => { d[5501] = 100; });
    expect((await usdcOf()).operations).toContain('borrow');
    expect((await usdcOf()).notes).not.toContain('UTILIZATION_BORROW_BLOCKED');
  });
});

describe('Kamino FULL repay passes the owner\'s ceiling: the program can never take more than the reviewed maximum spend', () => {
  it('pays at most the ceiling when interest outruns it before landing (PoC C), leaving the residual debt for reconciliation', async () => {
    const { chain, wallet, owner } = setup({ accrueBeforeLandingBps: 300n }), ata = chain.fundToken(owner, USDC.asset.mint, 150n * USDC_UNIT);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', USDC, 101n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    expect(review).toMatchObject({ simulatedAmount: '100000000', maximumSpend: '101000000' });
    expect((await land(chain, wallet, review)).err).toBeNull();
    expect(150n * USDC_UNIT - chain.tokenBalance(ata)!).toBe(101n * USDC_UNIT);
    const after = await readKaminoPositionAfter(chain.rpc, review, chain.state.slot);
    expect(after.borrows).toEqual([expect.objectContaining({ reserve: USDC.reserve, amount: '2000000' })]);
    expect(chain.obligation(obligation)!.borrows.length).toBe(1);
  });
  it('repays native SOL in full with the wrapped ceiling as the amount and unwraps the remainder', async () => {
    const { chain, wallet, owner } = setup({}, 4n * SOL_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }], borrows: [{ reserve: SOL.reserve, amount: SOL_UNIT }] });
    const review = await simulateKaminoLending(workflow('repay', SOL, 1_010_000_000n, 'FULL'), owner, chain.rpc, NOW);
    const ixs = review.instructions.map(ix => ix.name);
    expect(ixs.slice(-2)).toEqual(['repay_obligation_liquidity_v2', 'CloseAccount']);
    expect(review).toMatchObject({ simulatedAmount: SOL_UNIT.toString(), maximumSpend: '1010000000' });
    const before = chain.lamports(owner);
    expect((await land(chain, wallet, review)).err).toBeNull();
    expect(before - chain.lamports(owner)).toBe(SOL_UNIT + BigInt(review.estimatedFeeLamports));
  });
});

describe('Kamino DEFAULT binds the owner\'s single vanilla Main Market obligation', () => {
  it('binds an existing id-1 obligation instead of opening id 0 (PoC D), and withdraws from it', async () => {
    const { chain, wallet, owner } = setup();
    chain.fundToken(owner, USDC.asset.mint, 100n * USDC_UNIT);
    const id1 = chain.seedObligation(owner, { id: 1, deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] });
    const supply = await simulateKaminoLending(workflow('supply', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(supply.position).toEqual({ kind: 'KAMINO_OBLIGATION', address: id1, id: '1', created: false });
    expect(names(supply)).not.toContain('init_obligation');
    expect((await land(chain, wallet, supply)).err).toBeNull();
    const withdraw = await simulateKaminoLending(workflow('withdraw', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(withdraw.position).toMatchObject({ address: id1, id: '1' });
    expect(chain.account(kaminoObligationAddress(owner, KAMINO_MAIN_MARKET.address, 0))).toBeNull();
  });
  it('refuses DEFAULT when the owner has several vanilla obligations (an explicit position still works)', async () => {
    const { chain, owner } = setup();
    chain.fundToken(owner, USDC.asset.mint, 100n * USDC_UNIT);
    chain.seedObligation(owner, { id: 0, deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] });
    const id2 = chain.seedObligation(owner, { id: 2, deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_AMBIGUOUS');
    await expect(simulateKaminoLending(workflow('withdraw', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_AMBIGUOUS');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', id2), owner, chain.rpc, NOW)).resolves.toMatchObject({ position: { address: id2, id: '2' } });
  });
  it('binds a higher vanilla id listed by getProgramAccounts when served; Multiply-style (non-vanilla) obligations are separate products', async () => {
    const served = setup({ programAccounts: 'SERVED' });
    served.chain.fundToken(served.owner, USDC.asset.mint, 100n * USDC_UNIT);
    const id9 = served.chain.seedObligation(served.owner, { id: 9, deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] });
    served.chain.seedObligation(served.owner, { tag: 2, address: createMockedSolanaWallet().owner, deposits: [{ reserve: SOL.reserve, liquidity: SOL_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), served.owner, served.chain.rpc, NOW)).resolves.toMatchObject({ position: { address: id9, id: '9', created: false } });
    // Without getProgramAccounts an id beyond 0..3 would be invisible and DEFAULT would open a second obligation: binding DEFAULT fails closed
    // instead, whatever made the call fail; an explicit position address still simulates (it needs no listing).
    const denied = setup({ programAccounts: 'DENIED' });
    denied.chain.fundToken(denied.owner, USDC.asset.mint, 100n * USDC_UNIT);
    const deniedId9 = denied.chain.seedObligation(denied.owner, { id: 9, deposits: [{ reserve: USDC.reserve, liquidity: 50n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), denied.owner, denied.chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE');
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT, 'EXACT', deniedId9), denied.owner, denied.chain.rpc, NOW))
      .resolves.toMatchObject({ position: { address: deniedId9, id: '9', created: false } });
    const failing = setup();
    failing.chain.fundToken(failing.owner, USDC.asset.mint, 100n * USDC_UNIT);
    const flaky: typeof failing.chain.rpc = (method, params) => method === 'getProgramAccounts' ? Promise.reject(new Error('Request timed out')) : failing.chain.rpc(method, params);
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), failing.owner, flaky, NOW)).rejects.toThrow('KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE');
    const multiply = setup();
    multiply.chain.fundToken(multiply.owner, USDC.asset.mint, 100n * USDC_UNIT);
    multiply.chain.seedObligation(multiply.owner, { tag: 2, address: createMockedSolanaWallet().owner, deposits: [{ reserve: SOL.reserve, liquidity: SOL_UNIT }] });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), multiply.owner, multiply.chain.rpc, NOW)).resolves.toMatchObject({ position: { id: '0', created: true } });
  });
});

describe('Kamino withdraw queue: only freely available liquidity can be borrowed or withdrawn', () => {
  it('refuses a borrow or withdrawal above available minus queued liquidity, and the market view states it', async () => {
    const { chain, wallet, owner } = setup();
    chain.seedObligation(owner, { deposits: [{ reserve: USDT.reserve, liquidity: 1_000n * USDC_UNIT }, { reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }] });
    const r = chain.reserve(USDT.reserve)!, queued = (r.liquidity.availableAmount - 50n * USDC_UNIT) * r.collateral.mintTotalSupply * ONE / kaminoReserveTotalSupplySf(r);
    chain.patchReserve(USDT.reserve, (_, dv) => dv.setBigUint64(6968, queued, true));
    const free = kaminoFreeLiquidity(chain.reserve(USDT.reserve)!);
    expect(free >= 50n * USDC_UNIT && free <= 50n * USDC_UNIT + 2n).toBe(true);
    await expect(simulateKaminoLending(workflow('withdraw', USDT, 100n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_LIQUIDITY');
    await expect(simulateKaminoLending(workflow('borrow', USDT, 60n * USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_INSUFFICIENT_LIQUIDITY');
    const usdt = (await readKaminoMarkets(chain.rpc, KAMINO_LEND_MAINNET, NOW, { provenance: 'MOCKED' }))[2]!;
    expect(usdt).toMatchObject({ marketId: 'kamino-main-usdt', status: 'ACTIVE', availableLiquidity: free.toString() });
    expect(usdt.notes).toContain('WITHDRAW_QUEUE_PENDING');
    const small = await simulateKaminoLending(workflow('withdraw', USDT, 40n * USDC_UNIT), owner, chain.rpc, NOW);
    expect((await land(chain, wallet, small)).err).toBeNull();
  });
});

describe('Kamino Review with interest accrued by refresh_reserve inside the simulation', () => {
  const ACCRUAL = 50n; // 0.5% per refresh: far above any real Review window, to exercise every rounding path
  it('refuses a FULL repay whose refreshed debt exceeds the ceiling with the closed code, and repays a sufficient ceiling exactly', async () => {
    const { chain, wallet, owner } = setup({ accrueOnRefreshBps: ACCRUAL }), ata = chain.fundToken(owner, USDC.asset.mint, 150n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    await expect(simulateKaminoLending(workflow('repay', USDC, 100_100_000n, 'FULL'), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_REPAY_CEILING_BELOW_DEBT');
    const review = await simulateKaminoLending(workflow('repay', USDC, 101n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    expect(review.simulatedAmount).toBe('100500000');
    expect(view(review.before).borrows[0]!.amount).toBe('100000000');
    expect(view(review.after).borrows).toEqual([]);
    expect((await land(chain, wallet, review)).err).toBeNull();
    expect(150n * USDC_UNIT - chain.tokenBalance(ata)!).toBe(100_500_000n);
  });
  it('repays exactly and borrows exactly on top of an accrued debt', async () => {
    const { chain, wallet, owner } = setup({ accrueOnRefreshBps: ACCRUAL });
    chain.fundToken(owner, USDC.asset.mint, 60n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }], borrows: [{ reserve: USDC.reserve, amount: 100n * USDC_UNIT }] });
    const repay = await simulateKaminoLending(workflow('repay', USDC, 40n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(repay.simulatedAmount).toBe('40000000');
    expect(view(repay.after).borrows[0]!.amount).toBe('60500000');
    expect((await land(chain, wallet, repay)).err).toBeNull();
    const borrow = await simulateKaminoLending(workflow('borrow', USDC, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(borrow.simulatedAmount).toBe('10000000');
    expect(BigInt(view(borrow.after).borrows[0]!.amount)).toBe(ceil(60_500_000n * 10_050n, 10_000n) + 10n * USDC_UNIT);
    expect((await land(chain, wallet, borrow)).err).toBeNull();
  });
  it('withdraws exactly (receiving at least the amount at the higher rate) and fully (the minimum is the authored amount), and supplies at the new rate', async () => {
    const { chain, wallet, owner } = setup({ accrueOnRefreshBps: ACCRUAL }), ata = chain.fundToken(owner, USDC.asset.mint, 0n);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }] });
    const exact = await simulateKaminoLending(workflow('withdraw', USDC, 400n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(BigInt(exact.simulatedAmount)).toBeGreaterThanOrEqual(400n * USDC_UNIT);
    expect(exact.minimumReceive).toBe('400000000');
    expect((await land(chain, wallet, exact)).err).toBeNull();
    expect(chain.tokenBalance(ata)).toBe(BigInt(exact.simulatedAmount));
    const full = await simulateKaminoLending(workflow('withdraw', USDC, 599n * USDC_UNIT, 'FULL'), owner, chain.rpc, NOW);
    // The simulation credits the accrued interest, but the reviewed minimum stays the authored amount (never above what the owner expected).
    expect(BigInt(full.simulatedAmount)).toBeGreaterThan(BigInt(view(full.before).deposits[0]!.amount));
    expect(full.minimumReceive).toBe('599000000');
    expect((await land(chain, wallet, full)).err).toBeNull();
    expect(chain.obligation(obligation)!.deposits).toEqual([]);
    const supply = await simulateKaminoLending(workflow('supply', USDC, 100n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(BigInt(supply.simulatedAmount)).toBeLessThanOrEqual(100n * USDC_UNIT);
    const balance = chain.tokenBalance(ata)!;
    expect((await land(chain, wallet, supply)).err).toBeNull();
    expect(balance - chain.tokenBalance(ata)!).toBe(BigInt(supply.simulatedAmount));
  });
});

describe('Kamino obligations with many reserves', () => {
  /** Active Main Market reserves outside the registry pins (copies of the real USDC reserve bytes at new addresses; not in the market lookup table). */
  const clones = (chain: Chain, n: number) => Array.from({ length: n }, () => {
    const address = createMockedSolanaWallet().owner, usdc = chain.account(USDC.reserve)!;
    chain.setAccount(address, { ...usdc, data: Uint8Array.from(usdc.data) });
    return address;
  });
  it('refreshes every other reserve before the action and lists them as refresh_obligation remaining accounts in deposits-then-borrows order', async () => {
    const { chain, wallet, owner } = setup(), [extraDeposit, extraBorrow] = clones(chain, 2);
    const obligation = chain.seedObligation(owner, { deposits: [{ reserve: SOL.reserve, liquidity: 10n * SOL_UNIT }, { reserve: USDC.reserve, liquidity: 500n * USDC_UNIT },
      { reserve: extraDeposit!, liquidity: 100n * USDC_UNIT }], borrows: [{ reserve: USDT.reserve, amount: 50n * USDC_UNIT }, { reserve: extraBorrow!, amount: 5n * USDC_UNIT }] });
    const review = await simulateKaminoLending(workflow('borrow', USDT, 10n * USDC_UNIT), owner, chain.rpc, NOW);
    expect(names(review).filter(n => n === 'refresh_reserve').length).toBe(5);
    expect(review.instructions.at(-1)!.name).toBe('borrow_obligation_liquidity_v2');
    expect(view(review.after).borrows.map(b => [b.reserve, b.amount])).toEqual([[USDT.reserve, '60000000'], [extraBorrow!, '5000000']]);
    expect((await land(chain, wallet, review)).err).toBeNull();
    expect(chain.obligation(obligation)!.borrows[0]!.reserve).toBe(USDT.reserve);
  });
  it('refuses the largest obligation (8 deposits, 5 borrows) whose refreshes do not fit one transaction with the closed code', async () => {
    const { chain, owner } = setup(), extra = clones(chain, 12);
    chain.fundToken(owner, USDC.asset.mint, 100n * USDC_UNIT);
    chain.seedObligation(owner, { deposits: [{ reserve: USDC.reserve, liquidity: 1_000n * USDC_UNIT }, ...extra.slice(0, 7).map(reserve => ({ reserve, liquidity: 100n * USDC_UNIT }))],
      borrows: extra.slice(7).map(reserve => ({ reserve, amount: USDC_UNIT })) });
    expect(chain.obligation(kaminoObligationAddress(owner))).toMatchObject({ deposits: { length: 8 }, borrows: { length: 5 } });
    await expect(simulateKaminoLending(workflow('supply', USDC, USDC_UNIT), owner, chain.rpc, NOW)).rejects.toThrow('KAMINO_LEND_TRANSACTION_TOO_LARGE');
  });
});
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b;
