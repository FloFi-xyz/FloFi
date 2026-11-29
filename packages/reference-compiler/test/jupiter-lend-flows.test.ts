// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JUPITER_LEND_MAINNET as P, JUPITER_LEND_PROGRAM as JL, SOLANA_LENDING_SYSTEM as S, type JupiterEarnMarket, type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { createSolanaLendingNode, type SemanticWorkflow, type SolanaLendingAmountMode, type SolanaLendingOperation } from '@defi-workflow-engine/workflow-contracts';
import { decodeJupiterLending, decodeJupiterPosition, discoverJupiterLendPositionsReport, decodeJupiterUserBorrowPosition, decodeJupiterUserSupplyPosition, decodeJupiterVaultConfig, jupiterEarnAccounts,
  jupiterLendFullRepayCeiling, jupiterLendPda, readJupiterLendPositionAfter, simulateJupiterLending, JUPITER_LEND_MAX_BORROW_APR_BPS, JUPITER_LEND_TICKS } from '../src/jupiter-lend.js';
import { solanaLendingFullRepayCeiling } from '../src/solana-lending-dispatch.js';
import { createMockedJupiterLendChain, encodeMockedLending, encodeMockedUserBorrowPosition, encodeMockedUserSupplyPosition, encodeMockedVaultConfig,
  type MockedJupiterLendOptions } from '../src/jupiter-lend-mock.js';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { assertSolanaLendingReview, verifySignedSolanaLending, type SolanaLendingPorts, type SolanaLendingReview } from '../src/solana-lending.js';
import { associatedTokenAddress, base58Encode, fromBase64, parseTransaction, serializeTransaction, toBase64 } from '../src/solana.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: every Jupiter Lend operation end to end on the MOCKED loopback chain seeded from REAL mainnet
 * account bytes (PUBLIC_READ_ONLY fixture): Simulate → Review guard → the owner's MOCKED wallet signature → exact-bytes verification → one
 * landing, then the chain state and the recomputed position. Refusals cover every closed code this layer owns. Nothing is public evidence.
 */
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/jupiter-lend-mainnet-accounts.json', import.meta.url), 'utf8')) as { capturedAt: string;
  accounts: NonNullable<MockedJupiterLendOptions['seed']> };
const NOW_S = Math.floor(Date.parse(FIXTURE.capturedAt) / 1000) + 120;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', WSOL = 'So11111111111111111111111111111111111111112';
const earn = (symbol: string) => P.markets.find(m => m.product === 'JUPITER_EARN' && m.asset.symbol === symbol) as JupiterEarnMarket;
const vault = (id: number) => P.markets.find(m => m.product === 'JUPITER_VAULT' && m.vaultId === id) as JupiterVaultMarket;
const key = (text: string) => base58Encode(createHash('sha256').update(text).digest());
const SOL = 1_000_000_000n, ONE_USD = 1_000_000n;

function workflow(marketAddress: string, operation: SolanaLendingOperation, amount: bigint, mode: SolanaLendingAmountMode = 'EXACT', position = 'DEFAULT',
  asset?: { mint: string; decimals: number }, protocol: 'jupiter-lend' | 'kamino-lend' = 'jupiter-lend'): SemanticWorkflow {
  const m = P.markets.find(x => x.address === marketAddress);
  const a = asset ?? (m?.product === 'JUPITER_VAULT' ? operation === 'supply' || operation === 'withdraw' ? m.collateral : m.debt : m?.product === 'JUPITER_EARN' ? m.asset : { mint: USDC, decimals: 6 });
  return { schemaVersion: '1.0.0', workflowId: 'wf-jlend', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: P.chain, protocol, operation,
    market: marketAddress, asset: { mint: a.mint, decimals: a.decimals, program: 'spl-token' }, amount: amount.toString(), mode, position })] } as SemanticWorkflow;
}
function setup(options: MockedJupiterLendOptions = {}, funds: { sol?: bigint; usdc?: bigint; usdt?: bigint } = { sol: 10n * SOL, usdc: 100n * ONE_USD, usdt: 100n * ONE_USD }) {
  const chain = createMockedJupiterLendChain({ seed: FIXTURE.accounts, nowSeconds: NOW_S, ...options }), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, funds.sol ?? 0n);
  if (funds.usdc) chain.fundToken(wallet.owner, USDC, funds.usdc);
  if (funds.usdt) chain.fundToken(wallet.owner, USDT, funds.usdt);
  const now = () => Number(chain.state.now) * 1000;
  const simulate = (w: SemanticWorkflow, owner = wallet.owner, ports: SolanaLendingPorts = chain.ports) => simulateJupiterLending(w, owner, chain.rpc, ports, now());
  async function land(review: SolanaLendingReview, w: SemanticWorkflow) {
    assertSolanaLendingReview(review, w, wallet.owner, await chain.rpc('getBlockHeight', []) as number, now() + 1_000);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    const signature = await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    expect(signature).toBe(signed.signature);
    const status = await chain.rpc('getSignatureStatuses', [[signature]]) as { value: ({ err: unknown } | null)[] };
    expect(status.value[0]?.err).toBeNull();
    return signed;
  }
  const run = async (w: SemanticWorkflow) => { const review = await simulate(w); await land(review, w); return review; };
  return { chain, wallet, now, simulate, land, run, usdc: () => chain.tokenAmount(chain.ata(wallet.owner, USDC)) ?? 0n, usdt: () => chain.tokenAmount(chain.ata(wallet.owner, USDT)) ?? 0n,
    lamports: () => chain.lamports(wallet.owner) };
}
const fee = (review: SolanaLendingReview) => BigInt(review.estimatedFeeLamports);

describe('Jupiter Lend Earn end to end (MOCKED, real mainnet market bytes)', () => {
  it('supplies USDC: deposit into jlUSDC shares, exact debit, created share ATA, recomputed after landing', async () => {
    const env = setup(), w = workflow(earn('USDC').address, 'supply', 10n * ONE_USD), m = earn('USDC');
    const review = await env.simulate(w);
    expect(review).toMatchObject({ format: 'gryloo.solana-lending-review.v1', protocol: 'jupiter-lend', adapterId: 'jupiter.lend', providerLabel: 'Jupiter Lend', product: 'JUPITER_EARN',
      marketId: 'jupiter-lend-earn-usdc', operation: 'supply', mode: 'EXACT', simulatedAmount: '10000000', maximumSpend: '10000000', minimumReceive: '0', provider: null, lookupTables: {},
      position: { kind: 'JUPITER_EARN_SHARES', address: jupiterEarnAccounts(m, env.wallet.owner).shareAccount, id: null, created: true },
      risk: { model: 'NONE', applies: false, passed: true }, computeUnitPrice: '200000' });
    expect(review.instructions.map(i => i.name)).toEqual(['set-compute-unit-limit', 'set-compute-unit-price', 'create-associated-token-account', 'deposit']);
    expect(review.setup).toEqual([{ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: jupiterEarnAccounts(m, env.wallet.owner).shareAccount, lamports: '2039280', recoverable: true }]);
    expect(review.before).toMatchObject({ model: 'JUPITER_EARN', shares: '0', shareAccount: null });
    expect(review.after).toMatchObject({ model: 'JUPITER_EARN', source: 'SIMULATED', underlying: { mint: USDC, amount: '9999999' } });
    expect(review.simulationResult.tokens.map(t => [t.role, t.before, t.after])).toEqual([['ASSET', '100000000', '90000000'], ['SHARES', '0', (review.after as { shares: string }).shares]]);
    expect(review.policy.spendLimits[0]?.maximumAmount).toBe('10000000');
    expect(review.computeUnitLimit).toBeLessThan(P.maximumComputeUnits);
    const balance = env.lamports();
    await env.land(review, w);
    expect(env.usdc()).toBe(90n * ONE_USD);
    expect(balance - env.lamports()).toBe(fee(review) + 2_039_280n);
    const after = await readJupiterLendPositionAfter(env.chain.rpc, review, env.chain.state.slot, env.now());
    expect(after).toMatchObject({ model: 'JUPITER_EARN', shares: (review.after as { shares: string }).shares, source: 'CHAIN_RECOMPUTED' });
  });
  it('accepts a FULL withdraw whose expected amount was projected to a server clock ahead of the chain (shortfall at most 1 bp), reviewing what it simulates', async () => {
    const env = setup(), m = earn('USDC');
    await env.run(workflow(m.address, 'supply', 10n * ONE_USD));
    // The Dashboard / Chat expected amount is discovery's projection at the server clock, here 10 minutes ahead of the chain.
    const ahead = env.now() + 600_000;
    const view = (await discoverJupiterLendPositionsReport(env.chain.rpc, P, env.wallet.owner, ahead)).positions.find(p => p.model === 'JUPITER_EARN')!;
    const expected = BigInt((view as { underlying: { amount: string } }).underlying.amount);
    const review = await simulateJupiterLending(workflow(m.address, 'withdraw', expected, 'FULL'), env.wallet.owner, env.chain.rpc, env.chain.ports, ahead);
    expect(BigInt(review.simulatedAmount)).toBeLessThan(expected);
    expect(review.minimumReceive).toBe(review.simulatedAmount);
    // A larger shortfall than 1 bp is still refused.
    await expect(simulateJupiterLending(workflow(m.address, 'withdraw', expected + expected / 5_000n, 'FULL'), env.wallet.owner, env.chain.rpc, env.chain.ports, ahead))
      .rejects.toThrow(/^JUPITER_LEND_/);
  });
  it('withdraws USDC exactly (shares burned, rounded up) and then fully (redeem of the exact share balance)', async () => {
    const env = setup(), m = earn('USDC');
    await env.run(workflow(m.address, 'supply', 10n * ONE_USD));
    const exact = await env.run(workflow(m.address, 'withdraw', 4n * ONE_USD));
    expect(exact).toMatchObject({ simulatedAmount: '4000000', minimumReceive: '4000000', maximumSpend: '0' });
    expect(exact.instructions.map(i => i.name)).toContain('withdraw');
    expect(env.usdc()).toBe(94n * ONE_USD);
    const full = await env.run(workflow(m.address, 'withdraw', 5n * ONE_USD, 'FULL'));
    expect(full.instructions.map(i => i.name)).toContain('redeem');
    expect(BigInt(full.simulatedAmount)).toBeGreaterThanOrEqual(5n * ONE_USD);
    // The reviewed minimum of a FULL exit is the authored expected amount (never above it), though the redeem pays the accrued value.
    expect(full.minimumReceive).toBe('5000000');
    expect(full.after).toMatchObject({ shares: '0' });
    expect(env.chain.tokenAmount(jupiterEarnAccounts(m, env.wallet.owner).shareAccount)).toBe(0n);
    expect(env.usdc()).toBe(94n * ONE_USD + BigInt(full.simulatedAmount));
  });
  it('supplies and withdraws native SOL through a temporary wSOL account that is closed in the same transaction', async () => {
    const env = setup(), m = earn('SOL'), wsol = env.chain.ata(env.wallet.owner, WSOL);
    const before = env.lamports(), supply = await env.run(workflow(m.address, 'supply', SOL));
    expect(supply.instructions.map(i => i.name)).toEqual(['set-compute-unit-limit', 'set-compute-unit-price', 'create-associated-token-account', 'system-transfer', 'sync-native',
      'create-associated-token-account', 'deposit', 'close-account']);
    expect(env.chain.account(wsol)).toBeNull();
    expect(before - env.lamports()).toBe(SOL + fee(supply) + 2_039_280n);
    const half = await env.run(workflow(m.address, 'withdraw', 400_000_000n));
    expect(half.simulatedAmount).toBe('400000000');
    const all = await env.run(workflow(m.address, 'withdraw', 590_000_000n, 'FULL'));
    expect(BigInt(all.simulatedAmount)).toBeGreaterThanOrEqual(590_000_000n);
    expect(env.chain.account(wsol)).toBeNull();
    expect(env.lamports()).toBe(before - fee(supply) - fee(half) - fee(all) - 2_039_280n - SOL + 400_000_000n + BigInt(all.simulatedAmount));
  });
  it('supplies USDT into its own Earn market', async () => {
    const env = setup(), review = await env.run(workflow(earn('USDT').address, 'supply', 25n * ONE_USD));
    expect([review.marketId, review.asset.mint, review.simulatedAmount]).toEqual(['jupiter-lend-earn-usdt', USDT, '25000000']);
    expect(env.usdt()).toBe(75n * ONE_USD);
  });
  it('accepts an empty pre-existing wSOL account (closed, its rent returned) and refuses one holding wrapped SOL', async () => {
    const env = setup(), wsol = env.chain.fundToken(env.wallet.owner, WSOL, 0n), before = env.lamports();
    const review = await env.run(workflow(earn('SOL').address, 'supply', SOL));
    expect(env.chain.account(wsol)).toBeNull();
    expect(before - env.lamports()).toBe(SOL + fee(review) + 2_039_280n - 2_039_280n);
    const held = setup(); held.chain.fundToken(held.wallet.owner, WSOL, 5n);
    await expect(held.simulate(workflow(earn('SOL').address, 'supply', SOL))).rejects.toThrow('JUPITER_LEND_WRAPPED_SOL_ACCOUNT_PRESENT');
  });
});

describe('Jupiter Lend Borrow vault end to end (provider-built operate, FloFi-verified)', () => {
  it('opens a vault 1 position with SOL collateral (init_position + operate; asks amount − 1 so the +1 rounding never exceeds the amount)', async () => {
    const env = setup(), m = vault(1), w = workflow(m.address, 'supply', 2n * SOL), lamports = env.lamports();
    const review = await env.simulate(w);
    expect(review).toMatchObject({ product: 'JUPITER_VAULT', marketId: 'jupiter-lend-vault-1', simulatedAmount: '2000000000', maximumSpend: '2000000000', minimumReceive: '0',
      position: { kind: 'JUPITER_VAULT_POSITION', address: jupiterLendPda.position(1, 11162), id: '11162', created: true },
      provider: { kind: 'JUPITER_LEND_API', endpoint: 'https://api.jup.ag/lend/v1/borrow/operate-instructions' }, risk: { model: 'JUPITER_VAULT_RATIO', applies: false, passed: true } });
    expect(Object.keys(review.lookupTables)).toEqual(['3eB86bwSJanGwLo5WoMQZL7Bk7uubCRggZKshJKJVKwx']);
    expect(review.instructions.map(i => i.name)).toEqual(['set-compute-unit-limit', 'set-compute-unit-price', 'create-associated-token-account', 'system-transfer', 'sync-native',
      'create-associated-token-account', 'init-position', 'operate', 'close-account']);
    expect(review.setup.filter(s => s.kind === 'POSITION').map(s => s.recoverable)).toEqual([false, false, false, false]);
    expect(review.before).toMatchObject({ model: 'JUPITER_VAULT', exists: false, nftId: 11162, collateral: { amount: '0' }, debt: { amount: '0' } });
    expect(review.after).toMatchObject({ exists: true, debt: { amount: '0' }, oraclePrice: '70384627670000000', collateralFactorBps: 8000, liquidationThresholdBps: 8500 });
    expect(env.chain.state.apiCalls).toEqual([{ path: '/borrow/operate-instructions', body: { vaultId: 1, positionId: 0, signer: env.wallet.owner, colAmount: '1999999999', debtAmount: '0' } }]);
    await env.land(review, w);
    expect(lamports - env.lamports()).toBe(2n * SOL + fee(review) + BigInt(review.accountCreationLamports));
    expect(env.chain.tokenAmount(associatedTokenAddress(env.wallet.owner, jupiterLendPda.positionMint(1, 11162), S.token, S.associatedToken))).toBe(1n);
    const after = await readJupiterLendPositionAfter(env.chain.rpc, review, env.chain.state.slot, env.now());
    expect(after).toMatchObject({ model: 'JUPITER_VAULT', exists: true, nftId: 11162, collateral: (review.after as { collateral: unknown }).collateral, source: 'CHAIN_RECOMPUTED' });
  });
  it('borrows, repays exactly and fully, withdraws with debt inside the margin and then everything', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m.address, 'supply', 2n * SOL));
    const borrow = await env.run(workflow(m.address, 'borrow', 40n * ONE_USD));
    expect(borrow).toMatchObject({ simulatedAmount: '40000000', minimumReceive: '40000000', maximumSpend: '0', position: { id: '11162', created: false } });
    expect(borrow.risk).toMatchObject({ applies: true, liquidationBps: 8500, limitBps: 4250, passed: true });
    expect(borrow.risk.measuredBps).toBeGreaterThan(2_800);
    expect(borrow.policy.accountRiskRules[0]).toMatchObject({ maximumLtvBps: 4250, minimumHealthFactorNumerator: '2' });
    expect(borrow.instructions.map(i => i.name)).toContain('operate');
    expect(env.usdc()).toBe(140n * ONE_USD);
    const withdraw = await env.run(workflow(m.address, 'withdraw', SOL / 4n));
    expect(withdraw).toMatchObject({ simulatedAmount: '250000000', minimumReceive: '250000000', risk: { applies: true, passed: true } });
    const repay = await env.run(workflow(m.address, 'repay', 10n * ONE_USD));
    expect(repay).toMatchObject({ simulatedAmount: '10000000', maximumSpend: '10000000', risk: { applies: false } });
    expect(env.usdc()).toBe(130n * ONE_USD);
    const debtLeft = BigInt((repay.after as { debt: { amount: string } }).debt.amount);
    expect(debtLeft).toBeGreaterThanOrEqual(29n * ONE_USD);
    const full = await env.run(workflow(m.address, 'repay', 35n * ONE_USD, 'FULL'));
    expect(full.maximumSpend).toBe('35000000');
    expect(BigInt(full.simulatedAmount)).toBeGreaterThan(debtLeft);
    expect(full.after).toMatchObject({ debt: { amount: '0' } });
    expect(decodeJupiterPosition(env.chain.account(jupiterLendPda.position(1, 11162))!.data)).toMatchObject({ isSupplyOnly: true, tick: JUPITER_LEND_TICKS.init });
    const lamports = env.lamports(), exit = await env.run(workflow(m.address, 'withdraw', 1_700_000_000n, 'FULL'));
    expect(BigInt(exit.simulatedAmount)).toBeGreaterThanOrEqual(1_700_000_000n);
    expect(exit.minimumReceive).toBe('1700000000');
    expect(exit.after).toMatchObject({ collateral: { amount: '0' } });
    expect(env.lamports() - lamports).toBe(BigInt(exit.simulatedAmount) - fee(exit));
  });
  it('borrows USDT on vault 2 and uses an explicit position address', async () => {
    const env = setup(), m = vault(2);
    const opened = await env.run(workflow(m.address, 'supply', SOL));
    const position = opened.position.address!;
    const borrow = await env.run(workflow(m.address, 'borrow', 10n * ONE_USD, 'EXACT', position));
    expect([borrow.asset.mint, borrow.position.address, borrow.simulatedAmount]).toEqual([USDT, position, '10000000']);
    expect(env.usdt()).toBe(110n * ONE_USD);
  });
  it('creates the owner borrow-token ATA itself when missing (the API\'s own creation is replaced)', async () => {
    const env = setup({}, { sol: 10n * SOL }), m = vault(1);
    // operate names both owner ATAs: the first operation creates the missing USDC ATA (FloFi's CreateIdempotent; the API's own creation is dropped).
    const supply = await env.run(workflow(m.address, 'supply', 2n * SOL));
    expect(supply.setup).toEqual(expect.arrayContaining([{ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: env.chain.ata(env.wallet.owner, USDC), lamports: '2039280', recoverable: true }]));
    expect(supply.instructions.filter(i => i.programId === S.associatedToken)).toHaveLength(2);
    const review = await env.run(workflow(m.address, 'borrow', 5n * ONE_USD));
    expect(review.setup.filter(s => s.kind === 'ASSOCIATED_TOKEN_ACCOUNT')).toEqual([]);
    expect(env.usdc()).toBe(5n * ONE_USD);
  });
  it('covers interest accrued until landing on a FULL repay; an EXACT repay that leaves dust is refused by the program simulation', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m.address, 'supply', 2n * SOL));
    const borrowed = await env.run(workflow(m.address, 'borrow', 20n * ONE_USD));
    env.chain.advanceTime(30 * 86_400);
    const dust = env.simulate(workflow(m.address, 'repay', 20n * ONE_USD));
    await expect(dust).rejects.toThrow('JUPITER_LEND_SIMULATION_FAILED');
    await expect(dust.catch((e: Error) => { throw e.cause; })).rejects.toMatchObject({ err: { InstructionError: [expect.any(Number), { Custom: 6013 }] } });
    const full = await env.simulate(workflow(m.address, 'repay', 21n * ONE_USD, 'FULL'));
    expect(BigInt((full.before as { debt: { amount: string } }).debt.amount)).toBeGreaterThan(BigInt((borrowed.after as { debt: { amount: string } }).debt.amount));
    env.chain.advanceTime(45);
    await env.land(full, workflow(m.address, 'repay', 21n * ONE_USD, 'FULL'));
    expect(decodeJupiterPosition(env.chain.account(jupiterLendPda.position(1, 11162))!.data).isSupplyOnly).toBe(true);
  });
});

describe('Jupiter Lend pre-funded addresses (anyone can send lamports to a derivable address) never block the owner', () => {
  const dust = (lamports: bigint) => ({ lamports, owner: S.system, data: new Uint8Array() });
  it('creates the jlToken ATA over a pre-funded address and wraps SOL through a pre-funded wSOL address, paying only the shortfall', async () => {
    const env = setup(), m = earn('USDC'), share = jupiterEarnAccounts(m, env.wallet.owner).shareAccount;
    env.chain.setAccount(share, dust(1_000_000n));
    const before = env.lamports(), review = await env.run(workflow(m.address, 'supply', 10n * ONE_USD));
    expect(review.position).toMatchObject({ address: share, created: true });
    expect(review.setup).toEqual([{ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: share, lamports: '2039280', recoverable: true }]);
    expect(review.accountCreationLamports).toBe('1039280');
    expect(review.simulationResult.tokens.find(t => t.role === 'SHARES')).toMatchObject({ before: '0', closed: false });
    expect(before - env.lamports()).toBe(fee(review) + 1_039_280n);
    const sol = setup(), wsol = sol.chain.ata(sol.wallet.owner, WSOL);
    sol.chain.setAccount(wsol, dust(3_000_000n));
    const ahead = sol.lamports(), supply = await sol.run(workflow(earn('SOL').address, 'supply', SOL));
    expect(sol.chain.account(wsol)).toBeNull();
    // The wSOL address's pre-funded lamports come back to the owner when the account closes.
    expect(ahead - sol.lamports()).toBe(SOL + fee(supply) + BigInt(supply.accountCreationLamports) - 3_000_000n);
  });
  it('opens a vault position over pre-funded position, mint, NFT account and metadata addresses and creates the debt ATA over a pre-funded one', async () => {
    const env = setup({}, { sol: 10n * SOL }), m = vault(1), owner = env.wallet.owner, nft = 11162;
    const position = jupiterLendPda.position(1, nft), mint = jupiterLendPda.positionMint(1, nft), nftAccount = env.chain.ata(owner, mint), metadata = jupiterLendPda.metadata(mint);
    const usdcAta = env.chain.ata(owner, USDC), funded = [position, mint, nftAccount, metadata, usdcAta];
    for (const address of funded) env.chain.setAccount(address, dust(1_000_000n));
    const before = env.lamports(), w = workflow(m.address, 'supply', 2n * SOL), review = await env.simulate(w);
    expect(review.position).toMatchObject({ address: position, id: String(nft), created: true });
    expect(review.setup.map(x => x.address).sort()).toEqual([...funded].sort());
    const deposits = review.setup.reduce((sum, x) => sum + BigInt(x.lamports), 0n);
    expect(BigInt(review.accountCreationLamports)).toBe(deposits - 5n * 1_000_000n);
    await env.land(review, w);
    expect(before - env.lamports()).toBe(2n * SOL + fee(review) + BigInt(review.accountCreationLamports));
    expect(env.chain.tokenAmount(nftAccount)).toBe(1n);
    // A pre-funded address is not a position: an explicit one is not found.
    const other = setup(), empty = jupiterLendPda.position(1, 4242);
    other.chain.setAccount(empty, dust(5_000_000n));
    await expect(other.simulate(workflow(m.address, 'borrow', ONE_USD, 'EXACT', empty))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
  });
  it('initializes a final tick over a pre-funded tick address (the official builder\'s init_tick), paying only its shortfall', async () => {
    const probe = setup(), m = vault(1);
    await probe.run(workflow(m.address, 'supply', 2n * SOL));
    const first = await probe.simulate(workflow(m.address, 'borrow', 40n * ONE_USD));
    const tick = first.setup.find(x => x.kind === 'TICK' && probe.chain.account(x.address) === null && first.instructions.some(i => i.name === 'init-tick'));
    expect(tick).toBeDefined();
    probe.chain.setAccount(tick!.address, dust(1_000_000n));
    const w = workflow(m.address, 'borrow', 40n * ONE_USD), review = await probe.simulate(w);
    expect(review.instructions.map(i => i.name)).toContain('init-tick');
    expect(review.setup.find(x => x.address === tick!.address)).toMatchObject({ kind: 'TICK', lamports: tick!.lamports, recoverable: false });
    expect(BigInt(review.accountCreationLamports)).toBe(BigInt(first.accountCreationLamports) - 1_000_000n);
    await probe.land(review, w);
    expect(probe.chain.account(tick!.address)).toMatchObject({ owner: JL.vaults, lamports: BigInt(tick!.lamports) });
  });
});

describe('Jupiter Lend vault post-state pricing and FULL repay bound', () => {
  it('prices the simulated position like the chain read: operate does not store the vault exchange prices', async () => {
    // VaultState bytes 83..115 hold the four stored exchange prices and 119..127 their timestamp (115..119 is next_position_id, which init_position moves).
    const env = setup(), m = vault(1), stateKey = jupiterLendPda.vaultState(1), data = () => env.chain.account(stateKey)!.data;
    const stored = () => Buffer.concat([data().subarray(83, 115), data().subarray(119, 127)]).toString('hex');
    const pricesBefore = stored(), w = workflow(m.address, 'supply', 2n * SOL), review = await env.simulate(w);
    await env.land(review, w);
    expect(stored()).toBe(pricesBefore);
    // The Review's simulated after-state equals the position as read back from chain after landing (same clock), to the base unit.
    const after = await readJupiterLendPositionAfter(env.chain.rpc, review, env.chain.state.slot, env.now());
    expect((after as { collateral: { amount: string } }).collateral.amount).toBe((review.after as { collateral: { amount: string } }).collateral.amount);
  });
  it('requires a FULL repay ceiling covering the protocol\'s maximum storable rate (u16 + the i16 magnifier maximum), not the vault\'s current magnifier', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m.address, 'supply', 2n * SOL));
    await env.run(workflow(m.address, 'borrow', 20n * ONE_USD));
    const read = await env.simulate(workflow(m.address, 'repay', 30n * ONE_USD, 'FULL')), debt = BigInt((read.before as { debt: { amount: string } }).debt.amount);
    const magnifier = decodeJupiterVaultConfig(env.chain.account(m.vaultConfig)!.data).borrowRateMagnifier;
    expect(magnifier).toBeLessThan(32_767);
    const current = jupiterLendFullRepayCeiling(debt, magnifier), maximum = jupiterLendFullRepayCeiling(debt);
    expect(maximum).toBeGreaterThan(current);
    await expect(env.simulate(workflow(m.address, 'repay', current, 'FULL'))).rejects.toThrow('JUPITER_LEND_REPAY_CEILING_INSUFFICIENT');
    await expect(env.simulate(workflow(m.address, 'repay', maximum - 1n, 'FULL'))).rejects.toThrow('JUPITER_LEND_REPAY_CEILING_INSUFFICIENT');
    await expect(env.simulate(workflow(m.address, 'repay', maximum, 'FULL'))).resolves.toMatchObject({ maximumSpend: maximum.toString() });
    // The surfaces' proposal is twice that headroom, so it always passes.
    expect(solanaLendingFullRepayCeiling('jupiter-lend', debt)).toBe(debt + 2n * (maximum - debt));
    // 983.02% APR: the u16 Liquidity rate plus the i16 magnifier maximum.
    expect(JUPITER_LEND_MAX_BORROW_APR_BPS).toBe(98_302n);
  });
});

describe('Jupiter Lend on the synthetic MOCKED state (no snapshot)', () => {
  it('runs Earn and vault operations end to end on generated accounts', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: NOW_S }), wallet = createMockedSolanaWallet(), now = NOW_S * 1000;
    chain.fundWallet(wallet.owner, 10n * SOL); chain.fundToken(wallet.owner, USDC, 50n * ONE_USD);
    for (const w of [workflow(earn('USDC').address, 'supply', 10n * ONE_USD), workflow(earn('SOL').address, 'supply', SOL), workflow(vault(1).address, 'supply', 2n * SOL),
      workflow(vault(1).address, 'borrow', 20n * ONE_USD), workflow(vault(1).address, 'repay', 30n * ONE_USD, 'FULL')]) {
      const review = await simulateJupiterLending(w, wallet.owner, chain.rpc, chain.ports, now);
      assertSolanaLendingReview(review, w, wallet.owner, await chain.rpc('getBlockHeight', []) as number, now + 1_000);
      const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
      await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }]);
      expect(((await chain.rpc('getSignatureStatuses', [[signed.signature]])) as { value: { err: unknown }[] }).value[0]!.err).toBeNull();
    }
    expect(chain.tokenAmount(chain.ata(wallet.owner, USDC))).toBeLessThan(40n * ONE_USD);
  });
});

describe('Jupiter Lend refusals (closed codes)', () => {
  it('keeps Earn and Borrow apart: Earn never borrows, repays, takes a position or backs a loan', async () => {
    const env = setup(), e = earn('USDC');
    await expect(env.simulate(workflow(e.address, 'borrow', ONE_USD))).rejects.toThrow('SOLANA_LENDING_OPERATION_UNSUPPORTED');
    await expect(env.simulate(workflow(e.address, 'repay', ONE_USD))).rejects.toThrow('SOLANA_LENDING_OPERATION_UNSUPPORTED');
    await expect(env.simulate(workflow(e.address, 'supply', ONE_USD, 'EXACT', jupiterLendPda.position(1, 7)))).rejects.toThrow('SOLANA_LENDING_POSITION_INVALID');
    expect(() => workflow(e.address, 'supply', ONE_USD, 'FULL')).toThrow('SOLANA_LENDING_FIELDS_INVALID');
    await env.run(workflow(earn('SOL').address, 'supply', SOL));
    await expect(env.simulate(workflow(vault(1).address, 'borrow', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
  });
  it('isolates protocols and markets', async () => {
    const env = setup();
    await expect(env.simulate(workflow('D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', 'supply', ONE_USD, 'EXACT', 'DEFAULT', { mint: USDC, decimals: 6 }, 'kamino-lend')))
      .rejects.toThrow('JUPITER_LEND_PROTOCOL_MISMATCH');
    await expect(env.simulate(workflow('D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', 'supply', ONE_USD, 'EXACT', 'DEFAULT', { mint: USDC, decimals: 6 })))
      .rejects.toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    await expect(env.simulate(workflow(key('not-a-market'), 'supply', ONE_USD, 'EXACT', 'DEFAULT', { mint: USDC, decimals: 6 }))).rejects.toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    await expect(env.simulate(workflow(vault(1).address, 'supply', ONE_USD, 'EXACT', 'DEFAULT', { mint: USDC, decimals: 6 }))).rejects.toThrow('SOLANA_LENDING_ASSET_MISMATCH');
    await expect(env.simulate(workflow(earn('USDC').address, 'supply', ONE_USD), 'not-an-address')).rejects.toThrow('SOLANA_LENDING_OWNER_REQUIRED');
    await expect(setup({ genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }).simulate(workflow(earn('USDC').address, 'supply', ONE_USD))).rejects.toThrow('JUPITER_LEND_WRONG_CLUSTER');
  });
  it('refuses insufficient balances, shares and collateral', async () => {
    const env = setup(), e = earn('USDC'), m = vault(1);
    await expect(env.simulate(workflow(e.address, 'supply', 200n * ONE_USD))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
    await expect(env.simulate(workflow(earn('SOL').address, 'supply', 20n * SOL))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
    await expect(env.simulate(workflow(e.address, 'withdraw', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
    await env.run(workflow(e.address, 'supply', 10n * ONE_USD));
    await expect(env.simulate(workflow(e.address, 'withdraw', 11n * ONE_USD))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
    await expect(env.simulate(workflow(e.address, 'withdraw', 11n * ONE_USD, 'FULL'))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
    await expect(env.simulate(workflow(m.address, 'supply', 20n * SOL))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
    await expect(env.simulate(workflow(m.address, 'withdraw', SOL))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
    await env.run(workflow(m.address, 'supply', SOL));
    await expect(env.simulate(workflow(m.address, 'withdraw', 2n * SOL))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_COLLATERAL');
    await expect(env.simulate(workflow(m.address, 'repay', ONE_USD))).rejects.toThrow('JUPITER_LEND_NO_DEBT');
    const poor = setup({}, { sol: 10n * SOL });
    await poor.run(workflow(m.address, 'supply', SOL));
    await poor.run(workflow(m.address, 'borrow', 5n * ONE_USD));
    poor.chain.fundToken(poor.wallet.owner, USDC, 0n);
    await expect(poor.simulate(workflow(m.address, 'repay', 2n * ONE_USD))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_BALANCE');
  });
  it('refuses withdrawals and borrows above what Liquidity can release now', async () => {
    const env = setup(), e = earn('USDC');
    await env.run(workflow(e.address, 'supply', 10n * ONE_USD));
    const position = decodeJupiterUserSupplyPosition(env.chain.account(e.supplyPosition)!.data);
    env.chain.setAccount(e.supplyPosition, { lamports: 1n, owner: JL.liquidity, data: encodeMockedUserSupplyPosition({ ...position, withdrawalLimit: position.amount, lastUpdate: env.chain.state.now }) });
    await expect(env.simulate(workflow(e.address, 'withdraw', ONE_USD))).rejects.toThrow('JUPITER_LEND_LIQUIDITY_INSUFFICIENT');
    const m = vault(1), borrowKey = jupiterLendPda.userBorrowPosition(USDC, m.vaultConfig);
    await env.run(workflow(m.address, 'supply', 2n * SOL));
    const borrow = decodeJupiterUserBorrowPosition(env.chain.account(borrowKey)!.data);
    env.chain.setAccount(borrowKey, { lamports: 1n, owner: JL.liquidity, data: encodeMockedUserBorrowPosition({ ...borrow, debtCeiling: borrow.amount, baseDebtCeiling: 0n, lastUpdate: env.chain.state.now }) });
    await expect(env.simulate(workflow(m.address, 'borrow', 5n * ONE_USD))).rejects.toThrow('JUPITER_LEND_LIQUIDITY_INSUFFICIENT');
  });
  it('refuses a borrow or withdraw past FloFi\'s 2x liquidation margin before the provider is asked', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m.address, 'supply', 2n * SOL));
    const calls = env.chain.state.apiCalls.length;
    // 2 SOL ≈ 140.8 USDC at the oracle price: half the 85% liquidation threshold is ≈ 59.8 USDC (the protocol's own CF would allow 112).
    await expect(env.simulate(workflow(m.address, 'borrow', 70n * ONE_USD))).rejects.toThrow('JUPITER_LEND_RISK_LIMIT_EXCEEDED');
    expect(env.chain.state.apiCalls.length).toBe(calls);
    await env.run(workflow(m.address, 'borrow', 50n * ONE_USD));
    await expect(env.simulate(workflow(m.address, 'withdraw', SOL / 2n))).rejects.toThrow('JUPITER_LEND_RISK_LIMIT_EXCEEDED');
    await expect(env.simulate(workflow(m.address, 'withdraw', 2n * SOL, 'FULL'))).rejects.toThrow('JUPITER_LEND_FULL_WITHDRAW_WITH_DEBT');
    await expect(env.simulate(workflow(m.address, 'repay', 60n * ONE_USD))).rejects.toThrow('JUPITER_LEND_REPAY_EXCEEDS_DEBT');
    await expect(env.simulate(workflow(m.address, 'repay', 50n * ONE_USD, 'FULL'))).rejects.toThrow('JUPITER_LEND_REPAY_CEILING_INSUFFICIENT');
  });
  it('binds only the owner\'s own single position: ambiguous, foreign, other-vault, non-ATA and liquidated positions are refused', async () => {
    const env = setup(), m = vault(1), other = key('other-owner');
    env.chain.createPosition(env.wallet.owner, 2, { collateral: SOL });
    // A position in vault 2 is not a vault 1 position: a vault 1 borrow finds none; a vault 1 supply opens a new one.
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
    const theirs = env.chain.createPosition(other, 1, { collateral: SOL });
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD, 'EXACT', theirs.position))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_OWNED');
    const vault2 = env.chain.createPosition(env.wallet.owner, 2, { collateral: SOL });
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD, 'EXACT', vault2.position))).rejects.toThrow('JUPITER_LEND_POSITION_INVALID');
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD, 'EXACT', m.vaultConfig))).rejects.toThrow('JUPITER_LEND_POSITION_INVALID');
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD, 'EXACT', jupiterLendPda.position(1, 999_999)))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_FOUND');
    env.chain.createPosition(env.wallet.owner, 1, { collateral: SOL });
    env.chain.createPosition(env.wallet.owner, 1, { collateral: SOL });
    await expect(env.simulate(workflow(m.address, 'borrow', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_AMBIGUOUS');
    const held = setup();
    held.chain.createPosition(held.wallet.owner, 1, { collateral: SOL, holderAccount: key('non-ata-holder') });
    await expect(held.simulate(workflow(m.address, 'borrow', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_NOT_OWNED');
    const liquidated = setup();
    liquidated.chain.createPosition(liquidated.wallet.owner, 1, { collateral: SOL, debt: 20n * ONE_USD, liquidated: true });
    await expect(liquidated.simulate(workflow(m.address, 'repay', ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_LIQUIDATED');
  });
  it('refuses tampered provider output before anything is simulated', async () => {
    const cases: [string, NonNullable<MockedJupiterLendOptions['tamperOperate']>][] = [
      ['JUPITER_LEND_PROVIDER_AMOUNT_MISMATCH', r => { const op = r.instructions[r.instructions.length - 1]!, d = fromBase64(op.data, 1024); d[8] = d[8]! + 1; op.data = toBase64(d); }],
      ['JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED', r => { r.instructions[r.instructions.length - 1]!.accounts[24]!.pubkey = key('attacker-vault'); }],
      ['JUPITER_LEND_PROVIDER_INSTRUCTION_UNEXPECTED', r => { r.instructions.unshift({ programId: S.system, data: toBase64(Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])),
        accounts: r.instructions[0]!.accounts.slice(0, 1).concat([{ pubkey: key('attacker'), isSigner: false, isWritable: true }]) }); }],
      ['JUPITER_LEND_PROVIDER_ORACLE_MISMATCH', r => { r.instructions[r.instructions.length - 1]!.accounts[10]!.pubkey = key('attacker-oracle'); }],
      ['JUPITER_LEND_PROVIDER_LOOKUP_TABLE_MISMATCH', r => { r.addressLookupTableAddresses = [key('attacker-table')]; }],
      ['JUPITER_LEND_PROVIDER_POSITION_MISMATCH', r => { r.nftId += 1; }],
    ];
    for (const [code, tamperOperate] of cases) {
      const env = setup({ tamperOperate });
      await expect(env.simulate(workflow(vault(1).address, 'supply', SOL))).rejects.toThrow(code);
      // Only the read-only oracle price was simulated; the provider's instructions never reached a simulation.
      expect(env.chain.state.simulations).toBe(1);
      expect(env.chain.state.sent).toEqual([]);
    }
    await expect(setup().simulate(workflow(vault(1).address, 'supply', SOL), undefined, {})).rejects.toThrow('JUPITER_LEND_PROVIDER_UNAVAILABLE');
    await expect(setup().simulate(workflow(vault(1).address, 'supply', SOL), undefined, { jupiterLendApi: async () => { throw new Error('HTTP 503'); } }))
      .rejects.toThrow('JUPITER_LEND_PROVIDER_UNAVAILABLE');
    // The Lend API port's own closed answer stays itself (refused, rate limited, timed out, too large), never flattened to PROVIDER_UNAVAILABLE.
    for (const code of ['JUPITER_LEND_API_REFUSED', 'JUPITER_LEND_API_RATE_LIMITED', 'JUPITER_LEND_API_TIMEOUT', 'JUPITER_LEND_API_RESPONSE_TOO_LARGE']) {
      const env = setup();
      await expect(env.simulate(workflow(vault(1).address, 'supply', SOL), undefined, { jupiterLendApi: async () => { throw new Error(code); } })).rejects.toThrow(code);
      expect(env.chain.state.sent).toEqual([]);
    }
  });
  it('a DEFAULT vault Simulate whose position lookup the RPC refuses fails closed (POSITION_DISCOVERY_UNAVAILABLE); an explicit position still works', async () => {
    const env = setup(), mine = env.chain.createPosition(env.wallet.owner, 1, { collateral: 2n * SOL });
    const refusing = (method: string, params: readonly unknown[]) => method === 'getProgramAccounts' ? Promise.reject(new Error('SOLANA_RPC_METHOD_DENIED')) : env.chain.rpc(method, params);
    await expect(simulateJupiterLending(workflow(vault(1).address, 'borrow', 10n * ONE_USD), env.wallet.owner, refusing, env.chain.ports, env.now()))
      .rejects.toThrow('JUPITER_LEND_POSITION_DISCOVERY_UNAVAILABLE');
    const review = await simulateJupiterLending(workflow(vault(1).address, 'borrow', 10n * ONE_USD, 'EXACT', mine.position), env.wallet.owner, refusing, env.chain.ports, env.now());
    expect(review.position).toMatchObject({ address: mine.position, created: false });
  });
  it('fails closed on an unreadable oracle, a failed simulation, changed market state and a non-wallet owner', async () => {
    await expect(setup({ oracleWithoutReturnData: true }).simulate(workflow(vault(1).address, 'supply', SOL))).rejects.toThrow('JUPITER_LEND_ORACLE_UNAVAILABLE');
    const failing = setup({ failSimulation: true }), failed = failing.simulate(workflow(earn('USDC').address, 'supply', ONE_USD));
    await expect(failed).rejects.toThrow('JUPITER_LEND_SIMULATION_FAILED');
    await expect(failed.catch((e: Error) => { throw e.cause; })).rejects.toMatchObject({ logs: ['Program log: MOCKED forced failure'] });
    const tampered = setup(), e = earn('USDC');
    tampered.chain.setAccount(e.lending, { lamports: 1n, owner: JL.lending, data: encodeMockedLending({ ...decodeJupiterLending(tampered.chain.account(e.lending)!.data), fTokenMint: key('fake-jl') }) });
    await expect(tampered.simulate(workflow(e.address, 'supply', ONE_USD))).rejects.toThrow('JUPITER_LEND_MARKET_MISMATCH');
    for (const patch of [{ vaultType: 2 }, { borrowFee: 1 }]) {
      const env = setup(), m = vault(1);
      env.chain.setAccount(m.vaultConfig, { lamports: 1n, owner: JL.vaults, data: encodeMockedVaultConfig({ ...decodeJupiterVaultConfig(env.chain.account(m.vaultConfig)!.data), ...patch }) });
      await expect(env.simulate(workflow(m.address, 'supply', SOL))).rejects.toThrow('JUPITER_LEND_VAULT_UNSUPPORTED');
    }
    const program = setup(); program.chain.setAccount(program.wallet.owner, { lamports: 10n * SOL, owner: S.system, data: new Uint8Array(8) });
    await expect(program.simulate(workflow(earn('USDC').address, 'supply', ONE_USD))).rejects.toThrow('JUPITER_LEND_OWNER_NOT_WALLET');
    const missing = setup(); missing.chain.deleteAccount(missing.wallet.owner);
    await expect(missing.simulate(workflow(earn('USDC').address, 'supply', ONE_USD))).rejects.toThrow('JUPITER_LEND_INSUFFICIENT_SOL');
  });
  it('guards the Review: commitment, owner, semantic revision, freshness and blockhash validity', async () => {
    const env = setup(), w = workflow(earn('USDC').address, 'supply', 10n * ONE_USD), review = await env.simulate(w);
    const height = await env.chain.rpc('getBlockHeight', []) as number, at = env.now() + 1_000;
    expect(() => assertSolanaLendingReview(review, w, env.wallet.owner, height, at)).not.toThrow();
    expect(() => assertSolanaLendingReview({ ...review, maximumSpend: '1' }, w, env.wallet.owner, height, at)).toThrow('JUPITER_LEND_AUTHORIZATION_INVALID');
    expect(() => assertSolanaLendingReview(review, w, key('someone-else'), height, at)).toThrow('JUPITER_LEND_WRONG_OWNER');
    expect(() => assertSolanaLendingReview(review, workflow(earn('USDC').address, 'supply', 11n * ONE_USD), env.wallet.owner, height, at)).toThrow('JUPITER_LEND_SEMANTIC_REVISION_CHANGED');
    expect(() => assertSolanaLendingReview(review, w, env.wallet.owner, height, Date.parse(review.expiresAt))).toThrow('JUPITER_LEND_REVIEW_EXPIRED');
    expect(() => assertSolanaLendingReview(review, w, env.wallet.owner, review.lastValidBlockHeight - 20, at)).toThrow('JUPITER_LEND_REVIEW_EXPIRED');
    // An expired blockhash never lands.
    const signed = verifySignedSolanaLending(review, env.wallet.sign(review.unsignedTransaction));
    env.chain.advance(200);
    await expect(env.chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).rejects.toThrow('Blockhash not found');
  });
  it('accepts only the reviewed bytes with the owner\'s signature, and lands a duplicate once', async () => {
    const env = setup(), w = workflow(earn('USDC').address, 'supply', 10n * ONE_USD), review = await env.simulate(w);
    const { signatures, message } = parseTransaction(fromBase64(env.wallet.sign(review.unsignedTransaction), 2048));
    const changed = Uint8Array.from(message); changed[changed.length - 20] = changed[changed.length - 20]! ^ 1;
    expect(() => verifySignedSolanaLending(review, toBase64(serializeTransaction(signatures[0]!, changed)))).toThrow('JUPITER_LEND_TRANSACTION_CHANGED');
    expect(() => verifySignedSolanaLending(review, createMockedSolanaWallet().sign(review.unsignedTransaction))).toThrow('JUPITER_LEND_SIGNATURE_INVALID');
    const signed = await env.land(review, w);
    expect(await env.chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).toBe(signed.signature);
    expect(env.usdc()).toBe(90n * ONE_USD);
    expect(env.chain.state.transactions.size).toBe(1);
  });
  it('reconciles a submission whose RPC answer was lost, and observes a dropped one as absent', async () => {
    const lost = setup({ send: 'RPC_ERROR_AFTER_LANDING' }), w = workflow(vault(1).address, 'supply', SOL), review = await lost.simulate(w);
    const signed = verifySignedSolanaLending(review, lost.wallet.sign(review.unsignedTransaction));
    await expect(lost.chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }])).rejects.toThrow('Request timed out');
    const tx = await lost.chain.rpc('getTransaction', [signed.signature, { encoding: 'base64' }]) as { meta: { err: unknown; loadedAddresses: { writable: string[] } } };
    expect(tx.meta.err).toBeNull();
    expect(tx.meta.loadedAddresses.writable.length).toBeGreaterThan(0);
    expect(await readJupiterLendPositionAfter(lost.chain.rpc, review, lost.chain.state.slot, lost.now())).toMatchObject({ exists: true, nftId: 11162 });
    await expect(readJupiterLendPositionAfter(lost.chain.rpc, review, lost.chain.state.slot + 10, lost.now())).rejects.toThrow('JUPITER_LEND_RPC_UNAVAILABLE');
    const dropped = setup({ send: 'DROPPED' }), again = await dropped.simulate(w), sig = verifySignedSolanaLending(again, dropped.wallet.sign(again.unsignedTransaction));
    expect(await dropped.chain.rpc('sendTransaction', [sig.transaction, { encoding: 'base64' }])).toBe(sig.signature);
    expect(((await dropped.chain.rpc('getSignatureStatuses', [[sig.signature]])) as { value: unknown[] }).value[0]).toBeNull();
    expect(await readJupiterLendPositionAfter(dropped.chain.rpc, again, dropped.chain.state.slot, dropped.now())).toMatchObject({ exists: false });
  });
});
