// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JUPITER_LEND_MAINNET as P, JUPITER_LEND_PROGRAM as JL, SOLANA_LENDING_SYSTEM as S, type JupiterEarnMarket, type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { createSolanaLendingNode, type SemanticWorkflow, type SolanaLendingAmountMode, type SolanaLendingOperation } from '@defi-workflow-engine/workflow-contracts';
import { decodeJupiterOracle, decodeJupiterPosition, decodeJupiterTick, decodeJupiterTokenReserve, decodeJupiterVaultConfig, decodeJupiterVaultMetadata, decodeJupiterVaultState,
  discoverJupiterLendPositions, discoverJupiterLendPositionsReport, discoverJupiterLendVaultPositionNfts, i128Bytes, inspectJupiterLendOperate, jupiterFinalTick, jupiterLendPda,
  jupiterLendPositionMetadataAllows, jupiterLendPositionMintShape, jupiterLendPositionTokenAccount, jupiterPositionAmounts, jupiterVaultExchangePrices, simulateJupiterLending,
  JUPITER_LEND_MAX_BORROW_APR_BPS, JUPITER_LEND_TICKS, jupiterLendFullRepayCeiling, jupiterLendRepayAccrualBound, type JupiterLendOperateExpectation, type JupiterPosition } from '../src/jupiter-lend.js';
import { createMockedJupiterLendChain, encodeMockedMint, encodeMockedPosition, encodeMockedPositionMetadata, encodeMockedTick, encodeMockedTokenAccount,
  type MockedJupiterLendOptions, type MockedOperateResponse } from '../src/jupiter-lend-mock.js';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { assertSolanaLendingReview, verifySignedSolanaLending, type SolanaLendingReview } from '../src/solana-lending.js';
import { associatedTokenAddress, base58Encode, fromBase64, toBase64, u32Bytes } from '../src/solana.js';
import type { RawSolanaAccount } from '../src/solana-swap.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (review fixes): Jupiter Lend vault positions that already exist. Real PUBLIC_READ_ONLY mainnet bytes
 * (positions, ticks, position NFT mints and their Metaplex metadata, read-only getMultipleAccounts captures) and operate responses built here
 * from the official @jup-ag/lend 1.0.0 builder rules (getOperateContext, getOtherInstructionsOperate, loadRelevantTicksHasDebtArrays; read as
 * data only), independent of the MOCKED loopback API. They are not recorded official API outputs. Nothing here reaches a network.
 */
type Seed = NonNullable<MockedJupiterLendOptions['seed']>;
type Fixture = { slot: number; capturedAt: string; provenance: string; accounts: Record<string, { label: string; owner: string; lamports: string; data: string; missing?: boolean }> };
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/jupiter-lend-mainnet-accounts.json', import.meta.url), 'utf8')) as Fixture;
const NFTS = JSON.parse(readFileSync(new URL('./fixtures/jupiter-lend-mainnet-position-nfts.json', import.meta.url), 'utf8')) as Fixture;
const SEED = { ...FIXTURE.accounts, ...NFTS.accounts } as unknown as Seed;
const NOW_S = Math.floor(Date.parse(FIXTURE.capturedAt) / 1000) + 120;
const all = { ...FIXTURE.accounts, ...NFTS.accounts };
const byLabel = (label: string) => { const e = Object.entries(all).find(([, a]) => a.label === label); if (!e) throw new Error('fixture ' + label); return { address: e[0], ...e[1] }; };
const bytes = (label: string) => fromBase64(byLabel(label).data, 1_000_000);
const raw = (label: string): RawSolanaAccount => { const a = byLabel(label); return a.missing ? null : { lamports: BigInt(a.lamports), owner: a.owner, data: fromBase64(a.data, 1_000_000) }; };
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const earn = (symbol: string) => P.markets.find(m => m.product === 'JUPITER_EARN' && m.asset.symbol === symbol) as JupiterEarnMarket;
const vault = (id: number) => P.markets.find(m => m.product === 'JUPITER_VAULT' && m.vaultId === id) as JupiterVaultMarket;
const key = (text: string) => base58Encode(createHash('sha256').update(text).digest());
const SOL = 1_000_000_000n, ONE_USD = 1_000_000n, MIN = JUPITER_LEND_TICKS.min, INIT = JUPITER_LEND_TICKS.init;

function workflow(m: JupiterVaultMarket | JupiterEarnMarket, operation: SolanaLendingOperation, amount: bigint, mode: SolanaLendingAmountMode = 'EXACT', position = 'DEFAULT'): SemanticWorkflow {
  const a = m.product === 'JUPITER_VAULT' ? operation === 'supply' || operation === 'withdraw' ? m.collateral : m.debt : m.asset;
  return { schemaVersion: '1.0.0', workflowId: 'wf-jlend-positions', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: P.chain,
    protocol: 'jupiter-lend', operation, market: m.address, asset: { mint: a.mint, decimals: a.decimals, program: 'spl-token' }, amount: amount.toString(), mode, position })] } as SemanticWorkflow;
}
function setup(options: MockedJupiterLendOptions = {}) {
  const responses: MockedOperateResponse[] = [];
  const chain = createMockedJupiterLendChain({ seed: SEED, nowSeconds: NOW_S, ...options,
    tamperOperate: (r, body) => { options.tamperOperate?.(r, body); responses.push(JSON.parse(JSON.stringify(r)) as MockedOperateResponse); } });
  const wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 10n * SOL); chain.fundToken(wallet.owner, USDC, 100n * ONE_USD); chain.fundToken(wallet.owner, USDT, 100n * ONE_USD);
  const now = () => Number(chain.state.now) * 1000;
  const simulate = (w: SemanticWorkflow) => simulateJupiterLending(w, wallet.owner, chain.rpc, chain.ports, now());
  async function land(review: SolanaLendingReview, w: SemanticWorkflow) {
    assertSolanaLendingReview(review, w, wallet.owner, await chain.rpc('getBlockHeight', []) as number, now() + 1_000);
    const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
    await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }]);
    const status = await chain.rpc('getSignatureStatuses', [[signed.signature]]) as { value: ({ err: unknown } | null)[] };
    expect(status.value[0]?.err).toBeNull();
  }
  const run = async (w: SemanticWorkflow) => { const review = await simulate(w); await land(review, w); return review; };
  return { chain, wallet, now, simulate, land, run, responses, lastOperate: () => { const r = responses[responses.length - 1]!; return r.instructions[r.instructions.length - 1]!; },
    usdc: () => chain.tokenAmount(chain.ata(wallet.owner, USDC)) ?? 0n, lamports: () => chain.lamports(wallet.owner) };
}
const fee = (review: SolanaLendingReview) => BigInt(review.estimatedFeeLamports);
const position = (env: ReturnType<typeof setup>, address: string) => decodeJupiterPosition(env.chain.account(address)!.data);

describe('position NFT identity filters on real mainnet bytes', () => {
  it('every real position mint is a 1/1 classic mint without mint or freeze authority; early ones have no Metaplex metadata, later ones the vault admin\'s', () => {
    expect(NFTS.provenance).toBe('PUBLIC_READ_ONLY');
    expect(NFTS.slot).toBeGreaterThan(FIXTURE.slot);
    for (const [vaultId, nft] of [[1, 7], [1, 1], [2, 1], [1, 11161], [8, 3518]] as const) {
      const mint = byLabel(`vault.${vaultId}.positionMint.${nft}`);
      expect(mint.address).toBe(jupiterLendPda.positionMint(vaultId, nft));
      expect(jupiterLendPositionMintShape(raw(`vault.${vaultId}.positionMint.${nft}`))).toBe(true);
      expect(byLabel(`vault.${vaultId}.positionMetadata.${nft}`).address).toBe(jupiterLendPda.metadata(mint.address));
      expect(jupiterLendPositionMetadataAllows(raw(`vault.${vaultId}.positionMetadata.${nft}`), mint.address)).toBe(true);
    }
    // Missing on mainnet for the early positions (vault 1 nft 1 and 7, vault 2 nft 1); present, MetadataV1 by the vault admin, for later ones.
    expect([[1, 7], [1, 1], [2, 1]].map(([v, n]) => byLabel(`vault.${v}.positionMetadata.${n}`).missing)).toEqual([true, true, true]);
    const later = bytes('vault.1.positionMetadata.11161');
    expect([later[0], base58Encode(later.slice(1, 33)), base58Encode(later.slice(33, 65))]).toEqual([4, JL.vaultAdmin, jupiterLendPda.positionMint(1, 11161)]);
    expect(Buffer.from(later.slice(69, 84)).toString()).toBe('jupiter vault 1');
    // The mock writes the same shape the vaults program does.
    const mocked = encodeMockedPositionMetadata(1, jupiterLendPda.positionMint(1, 11161));
    expect(Buffer.from(mocked.slice(0, 65 + 4 + 32))).toEqual(Buffer.from(later.slice(0, 65 + 4 + 32)));
  });
  it('refuses ordinary NFTs (authorities kept), frozen mints, foreign metadata and metadata of another mint', () => {
    const shape = (data: Uint8Array, owner: string = S.token) => jupiterLendPositionMintShape({ lamports: 1n, owner, data });
    expect(shape(encodeMockedMint(0, 1n))).toBe(true);
    expect(shape(encodeMockedMint(0, 1n, key('master-edition')))).toBe(false);
    const frozen = encodeMockedMint(0, 1n); new DataView(frozen.buffer).setUint32(46, 1, true);
    expect(shape(frozen)).toBe(false);
    expect(shape(encodeMockedMint(0, 2n))).toBe(false);
    expect(shape(encodeMockedMint(6, 1n))).toBe(false);
    expect(shape(encodeMockedMint(0, 1n), 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')).toBe(false);
    const mint = jupiterLendPda.positionMint(1, 11161), meta = (data: Uint8Array, owner: string = S.metadata) => jupiterLendPositionMetadataAllows({ lamports: 1n, owner, data }, mint);
    expect(meta(encodeMockedPositionMetadata(1, mint))).toBe(true);
    expect(meta(encodeMockedPositionMetadata(1, mint, key('collection-authority')))).toBe(false);
    expect(meta(encodeMockedPositionMetadata(1, key('other-mint')))).toBe(false);
    expect(meta(encodeMockedPositionMetadata(1, mint), key('not-metaplex'))).toBe(false);
    expect(meta(new Uint8Array(0), S.system)).toBe(true);
    expect(jupiterLendPositionMetadataAllows(null, mint)).toBe(true);
  });
});

describe('position discovery with many NFTs in the wallet', () => {
  const addNft = (env: ReturnType<typeof setup>, label: string, mintData: Uint8Array, metadata?: Uint8Array) => {
    const mint = key(label);
    env.chain.setAccount(mint, { lamports: 1n, owner: S.token, data: mintData });
    env.chain.setAccount(associatedTokenAddress(env.wallet.owner, mint, S.token, S.associatedToken), { lamports: 1n, owner: S.token, data: encodeMockedTokenAccount(mint, env.wallet.owner, 1n) });
    if (metadata) env.chain.setAccount(jupiterLendPda.metadata(mint), { lamports: 1n, owner: S.metadata, data: metadata });
    return mint;
  };
  it('ignores ordinary NFTs and foreign-metadata 1/1 mints: discovery, DEFAULT open and DEFAULT borrow work, with one lookup per remaining candidate', async () => {
    const env = setup();
    for (let i = 0; i < 70; i++) addNft(env, `art-${i}`, encodeMockedMint(0, 1n, key(`edition-${i}`)));
    for (let i = 0; i < 5; i++) { const mint = key(`revoked-${i}`); addNft(env, `revoked-${i}`, encodeMockedMint(0, 1n), encodeMockedPositionMetadata(9, mint, key('artist'))); }
    env.chain.fundToken(env.wallet.owner, earn('USDC').fTokenMint, 2_000_000n);
    const early = env.chain.createPosition(env.wallet.owner, 2, { collateral: SOL, metadata: false });
    let lookups = 0;
    const rpc = (method: string, params: readonly unknown[]) => { if (method === 'getProgramAccounts') lookups++; return env.chain.rpc(method, params); };
    const nfts = await discoverJupiterLendVaultPositionNfts(rpc, P, env.wallet.owner);
    expect(nfts.map(n => [n.vaultId, n.position, n.manageable])).toEqual([[2, early.position, true]]);
    expect(lookups).toBe(1);
    const views = await discoverJupiterLendPositions(env.chain.rpc, P, env.wallet.owner, env.now());
    expect(views.map(v => v.model)).toEqual(['JUPITER_EARN', 'JUPITER_VAULT']);
    const opened = await env.run(workflow(vault(1), 'supply', 2n * SOL));
    expect(opened.position).toMatchObject({ created: true, id: '11162' });
    const borrowed = await env.simulate(workflow(vault(1), 'borrow', 10n * ONE_USD));
    expect(borrowed.position).toMatchObject({ address: opened.position.address, created: false });
  });
  it('a wallet stuffed with position-shaped mints fails closed for DEFAULT vault discovery, keeps Earn in the report, and an explicit position still works', async () => {
    const env = setup(), mine = env.chain.createPosition(env.wallet.owner, 1, { collateral: 2n * SOL });
    env.chain.fundToken(env.wallet.owner, earn('USDC').fTokenMint, 2_000_000n);
    for (let i = 0; i < 65; i++) addNft(env, `spam-${i}`, encodeMockedMint(0, 1n));
    await expect(discoverJupiterLendPositions(env.chain.rpc, P, env.wallet.owner, env.now())).rejects.toThrow('JUPITER_LEND_POSITION_DISCOVERY_LIMIT');
    const report = await discoverJupiterLendPositionsReport(env.chain.rpc, P, env.wallet.owner, env.now());
    expect(report.vaultDiscovery).toEqual({ status: 'UNAVAILABLE', reason: 'JUPITER_LEND_POSITION_DISCOVERY_LIMIT' });
    expect(report.positions.map(v => [v.model, v.model === 'JUPITER_EARN' ? v.shares : null])).toEqual([['JUPITER_EARN', '2000000']]);
    await expect(env.simulate(workflow(vault(1), 'borrow', 10n * ONE_USD))).rejects.toThrow('JUPITER_LEND_POSITION_DISCOVERY_LIMIT');
    const review = await env.simulate(workflow(vault(1), 'borrow', 10n * ONE_USD, 'EXACT', mine.position));
    expect(review.position).toMatchObject({ address: mine.position, created: false });
  });
});

describe('supply-only positions whose tick is INIT and tick_id is not 0 (real mainnet shape: vault 2 nft 1)', () => {
  it('supplies, borrows, repays in full and exits on the real vault 2 nft 1 Position, operating from MIN_TICK with tick id 0 like the official builder', async () => {
    const env = setup(), m = vault(2), address = jupiterLendPda.position(2, 1), mint = jupiterLendPda.positionMint(2, 1);
    expect(position(env, address)).toMatchObject({ vaultId: 2, nftId: 1, isSupplyOnly: true, tick: INIT, tickId: 1, supplyAmount: 0n });
    // The owner holds the real (metadata-less) position NFT in its ATA.
    env.chain.fundToken(env.wallet.owner, mint, 1n);
    const supply = await env.run(workflow(m, 'supply', SOL));
    expect(supply.position).toEqual({ kind: 'JUPITER_VAULT_POSITION', address, id: '1', created: false });
    const op = env.lastOperate();
    expect(op.accounts[13]!.pubkey).toBe(jupiterLendPda.tick(2, MIN));
    expect(op.accounts[15]!.pubkey).toBe(jupiterLendPda.tickIdLiquidation(2, MIN, 0));
    expect(op.accounts[15]!.pubkey).not.toBe(jupiterLendPda.tickIdLiquidation(2, MIN, 1));
    expect(position(env, address)).toMatchObject({ isSupplyOnly: true, tick: INIT, tickId: 1 });
    await env.run(workflow(m, 'borrow', 20n * ONE_USD));
    const borrowed = position(env, address);
    expect(borrowed.isSupplyOnly).toBe(false);
    // An earlier generation of that tick was liquidated (total_ids 3); this position is its current generation (tick_id 3).
    env.chain.setAccount(jupiterLendPda.tick(2, borrowed.tick), { lamports: 1n, owner: JL.vaults, data: encodeMockedTick(2, borrowed.tick, 3) });
    env.chain.setAccount(address, { lamports: 1n, owner: JL.vaults, data: encodeMockedPosition({ ...borrowed, tickId: 3 }) });
    await env.run(workflow(m, 'repay', 21n * ONE_USD, 'FULL'));
    expect(env.lastOperate().accounts[15]!.pubkey).toBe(jupiterLendPda.tickIdLiquidation(2, borrowed.tick, 3));
    // The program keeps the stored tick_id when the debt is gone: FloFi's own borrow → FULL repay leaves the same shape.
    expect(position(env, address)).toMatchObject({ isSupplyOnly: true, tick: INIT, tickId: 3 });
    const lamports = env.lamports(), exit = await env.run(workflow(m, 'withdraw', SOL - 10n, 'FULL'));
    expect(env.lastOperate().accounts[15]!.pubkey).toBe(jupiterLendPda.tickIdLiquidation(2, MIN, 0));
    expect(exit.after).toMatchObject({ collateral: { amount: '0' }, debt: { amount: '0' } });
    expect(env.lamports() - lamports).toBe(BigInt(exit.simulatedAmount) - fee(exit));
  });
  it('refuses a response that names the stored tick_id for an INIT-tick position', async () => {
    const env = setup({ tamperOperate: r => { r.instructions[r.instructions.length - 1]!.accounts[15]!.pubkey = jupiterLendPda.tickIdLiquidation(2, MIN, 1); } });
    env.chain.fundToken(env.wallet.owner, jupiterLendPda.positionMint(2, 1), 1n);
    await expect(env.simulate(workflow(vault(2), 'supply', SOL))).rejects.toThrow('JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
  });
});

describe('deposit and payback rounding that differs between the Review and the landing', () => {
  it('commits the authorized amount as the maximum spend for an EXACT supply however the simulation rounded, and a landing either way stays inside it', async () => {
    const exact = setup({ operateRounding: 'EXACT' }), w = workflow(vault(1), 'supply', SOL);
    const review = await exact.simulate(w);
    expect([review.simulatedAmount, review.maximumSpend, review.policy.spendLimits[0]?.maximumAmount]).toEqual(['999999999', '1000000000', '1000000000']);
    exact.chain.setOperateRounding('UP');
    const before = exact.lamports();
    await exact.land(review, w);
    expect(before - exact.lamports()).toBe(SOL + fee(review) + BigInt(review.accountCreationLamports));
    const up = setup(), again = await up.simulate(w);
    expect([again.simulatedAmount, again.maximumSpend]).toEqual(['1000000000', '1000000000']);
    up.chain.setOperateRounding('EXACT');
    const start = up.lamports();
    await up.land(again, w);
    // The wrap funded exactly the amount; the unspent lamport comes back when the temporary wSOL account closes.
    expect(start - up.lamports()).toBe(SOL - 1n + fee(again) + BigInt(again.accountCreationLamports));
  });
  it('commits the authorized amount for an EXACT repay and the ceiling for a FULL repay', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m, 'supply', 2n * SOL));
    await env.run(workflow(m, 'borrow', 30n * ONE_USD));
    env.chain.setOperateRounding('EXACT');
    const w = workflow(m, 'repay', 10n * ONE_USD), review = await env.simulate(w);
    expect([review.simulatedAmount, review.maximumSpend]).toEqual(['9999999', '10000000']);
    env.chain.setOperateRounding('UP');
    const before = env.usdc();
    await env.land(review, w);
    expect(before - env.usdc()).toBe(10n * ONE_USD);
    const full = await env.simulate(workflow(m, 'repay', 25n * ONE_USD, 'FULL'));
    expect(full.maximumSpend).toBe('25000000');
    expect(BigInt(full.simulatedAmount)).toBeLessThan(25n * ONE_USD);
  });
});

describe('FULL repay ceiling bound', () => {
  it('requires a ceiling covering interest at the protocol maximum rate over the validity window, so the payback can never exceed it', async () => {
    // u16 borrow rate (655.35% APR) + i16 magnifier (327.67%) over 600 s, rounded up, + 2 units; + 1 for the payback rounding.
    expect(JUPITER_LEND_MAX_BORROW_APR_BPS).toBe(98_302n);
    expect(jupiterLendRepayAccrualBound(30_000_000n, 0)).toBe(3_743n);
    expect(jupiterLendFullRepayCeiling(30_000_000n, 0)).toBe(30_003_744n);
    expect(jupiterLendFullRepayCeiling(30_000_000n)).toBeGreaterThan(jupiterLendFullRepayCeiling(30_000_000n, 0));
    const env = setup(), m = vault(1);
    await env.run(workflow(m, 'supply', 2n * SOL));
    await env.run(workflow(m, 'borrow', 30n * ONE_USD));
    const tight = workflow(m, 'repay', 30_000_100n, 'FULL');
    await expect(env.simulate(tight)).rejects.toThrow('JUPITER_LEND_REPAY_CEILING_INSUFFICIENT');
    const enough = await env.simulate(workflow(m, 'repay', 30_100_000n, 'FULL'));
    expect(BigInt(enough.simulatedAmount)).toBeLessThanOrEqual(BigInt(enough.maximumSpend));
    expect(enough.maximumSpend).toBe('30100000');
  });
  it('refuses an amount of one base unit for an EXACT vault supply or repay (it cannot be asked for as amount − 1)', async () => {
    const env = setup(), m = vault(1);
    await expect(env.simulate(workflow(m, 'supply', 1n))).rejects.toThrow('JUPITER_LEND_AMOUNT_TOO_SMALL');
  });
});

describe('the position post-state proves both sides of every vault operation', () => {
  const tampered = async (op: 'supply' | 'withdraw' | 'borrow' | 'repay', mode: SolanaLendingAmountMode, amount: bigint,
    patch: (p: { tick: number; supplyAmount: bigint; dustDebtAmount: bigint }) => void, withDebt = true) => {
    let armed = false;
    const env = setup({ tamperPostPosition: p => { if (armed) patch(p); } }), m = vault(1);
    await env.run(workflow(m, 'supply', 2n * SOL));
    if (withDebt) await env.run(workflow(m, 'borrow', 30n * ONE_USD));
    armed = true;
    const failure = env.simulate(workflow(m, op, amount, mode));
    await expect(failure).rejects.toThrow('JUPITER_LEND_SIMULATED_DELTA_MISMATCH');
    await expect(failure.catch((e: Error) => { throw e.cause; })).rejects.toMatchObject({ account: 'POSITION' });
  };
  it('refuses a borrow or repay that touches the raw collateral', async () => {
    await tampered('borrow', 'EXACT', 5n * ONE_USD, p => { p.supplyAmount -= 1n; });
    await tampered('repay', 'EXACT', 5n * ONE_USD, p => { p.supplyAmount += 1n; });
    await tampered('repay', 'FULL', 40n * ONE_USD, p => { p.supplyAmount -= 1n; });
  });
  it('refuses debt that moved more than the amount (borrow) or less than the amount (EXACT repay)', async () => {
    await tampered('borrow', 'EXACT', 5n * ONE_USD, p => { p.tick += 60; });
    await tampered('repay', 'EXACT', 5n * ONE_USD, p => { p.tick += 60; });
  });
  it('refuses an EXACT withdraw that took more collateral than the owner received, and a collateral operation that changed the debt', async () => {
    await tampered('withdraw', 'EXACT', SOL / 10n, p => { p.supplyAmount -= p.supplyAmount / 10n; });
    await tampered('withdraw', 'EXACT', SOL / 10n, p => { p.tick += 60; });
    await tampered('supply', 'EXACT', SOL / 10n, p => { p.tick += 60; });
  });
  it('accepts the untampered operations (same scenario)', async () => {
    const env = setup(), m = vault(1);
    await env.run(workflow(m, 'supply', 2n * SOL));
    await env.run(workflow(m, 'borrow', 30n * ONE_USD));
    for (const w of [workflow(m, 'borrow', 5n * ONE_USD), workflow(m, 'repay', 5n * ONE_USD), workflow(m, 'withdraw', SOL / 10n), workflow(m, 'supply', SOL / 10n)])
      await env.run(w);
    await env.run(workflow(m, 'repay', 40n * ONE_USD, 'FULL'));
  });
});

describe('inspection of existing-position operate responses built by the official SDK rules on real bytes (not recorded API outputs)', () => {
  const accounts = new Map(Object.entries(FIXTURE.accounts).map(([k, a]) => [k, { lamports: BigInt(a.lamports), owner: a.owner, data: fromBase64(a.data, 1_000_000) } as RawSolanaAccount]));
  const owner = key('nft-holder');
  const m = (a: string, s: boolean, w: boolean) => ({ pubkey: a, isSigner: s, isWritable: w });
  const vaultFacts = (id: number) => { const config = decodeJupiterVaultConfig(bytes(`vault.${id}.config`));
    // Both pinned vaults read the same SOL oracle account (captured once, labelled vault.1.oracle).
    return { config, state: decodeJupiterVaultState(bytes(`vault.${id}.state`)), metadata: decodeJupiterVaultMetadata(bytes(`vault.${id}.metadata`)),
      oracle: decodeJupiterOracle(accounts.get(config.oracle)!.data) }; };
  const arrayOf = (tick: number) => Math.floor((tick - MIN) / 2048);
  /** @jup-ag/lend 1.0.0 getOperateContext for an existing position: INIT tick → MIN_TICK / tick id 0; helpers only for a missing final tick. */
  function sdkResponse(id: number, nft: number, p: Pick<JupiterPosition, 'tick' | 'tickId'>, newCol: bigint, newDebt: bigint, finalTick: number, topmostRange?: [number, number]) {
    const { config, state, metadata, oracle } = vaultFacts(id), V = JL.vaults, vm = vault(id), c = config.supplyToken, d = config.borrowToken, liquidity = jupiterLendPda.liquidity();
    const currentTick = p.tick === INIT ? MIN : p.tick, currentTickId = p.tick === INIT ? 0 : p.tickId;
    const finalOnChain = accounts.get(jupiterLendPda.tick(id, finalTick)), finalIds = finalOnChain ? decodeJupiterTick(finalOnChain.data).totalIds : finalTick === MIN ? 0 : null;
    const ix = (accountsList: ReturnType<typeof m>[], data: number[]) => ({ programId: V, accounts: accountsList, data: toBase64(Uint8Array.from(data)) });
    const disc = (name: keyof typeof JL.instructions) => [...Buffer.from(JL.instructions[name], 'hex')], i32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, n, true); return [...b]; };
    const helpers = finalIds === null ? [ix([m(owner, true, true), m(vm.vaultConfig, false, false), m(jupiterLendPda.tick(id, finalTick), false, true), m(S.system, false, false)], [...disc('initTick'), id & 255, id >> 8, ...i32(finalTick)]),
      ...finalTick !== currentTick ? [ix([m(owner, true, true), m(jupiterLendPda.tick(id, finalTick), false, false), m(jupiterLendPda.tickIdLiquidation(id, finalTick, 0), false, true), m(S.system, false, false)],
        [...disc('initTickIdLiquidation'), id & 255, id >> 8, ...i32(finalTick), ...u32Bytes(0)])] : []] : [];
    const tickHasDebt = [...new Set([arrayOf(finalTick), ...topmostRange ? Array.from({ length: topmostRange[1] - topmostRange[0] + 1 }, (_, i) => topmostRange[0] + i) : [arrayOf(currentTick)]])];
    const positionMint = jupiterLendPda.positionMint(id, nft), ata = (mint: string) => associatedTokenAddress(owner, mint, S.token, S.associatedToken);
    const fixed = [m(owner, true, true), m(ata(c), false, true), m(ata(d), false, true), m(V, false, false), m(V, false, false), m(V, false, false), m(vm.vaultConfig, false, false),
      m(jupiterLendPda.vaultState(id), false, true), m(c, false, false), m(d, false, false), m(config.oracle, false, false), m(jupiterLendPda.position(id, nft), false, true),
      m(ata(positionMint), false, false), m(jupiterLendPda.tick(id, currentTick), false, true), m(jupiterLendPda.tick(id, finalTick), false, true),
      m(jupiterLendPda.tickIdLiquidation(id, currentTick, currentTickId), false, false), m(jupiterLendPda.tickIdLiquidation(id, finalTick, finalIds ?? 0), false, true),
      m(jupiterLendPda.branch(id, state.currentBranchId), false, true), m(jupiterLendPda.tokenReserve(c), false, true), m(jupiterLendPda.tokenReserve(d), false, true),
      m(jupiterLendPda.userSupplyPosition(c, vm.vaultConfig), false, true), m(jupiterLendPda.userBorrowPosition(d, vm.vaultConfig), false, true), m(jupiterLendPda.rateModel(c), false, false),
      m(jupiterLendPda.rateModel(d), false, false), m(associatedTokenAddress(liquidity, c, S.token, S.associatedToken), false, true),
      m(associatedTokenAddress(liquidity, d, S.token, S.associatedToken), false, true), m(V, false, false), m(V, false, false), m(liquidity, false, false), m(JL.liquidity, false, false),
      m(JL.oracle, false, false), m(S.token, false, false), m(S.token, false, false), m(S.associatedToken, false, false), m(S.system, false, false)];
    const remaining = [...oracle.sources.map(s => m(s.source, false, false)), m(jupiterLendPda.branch(id, state.currentBranchId), false, true), ...tickHasDebt.map(i => m(jupiterLendPda.tickHasDebt(id, i), false, true))];
    const operate = ix([...fixed, ...remaining], [...disc('operate'), ...i128Bytes(newCol), ...i128Bytes(newDebt), 1, 1, ...u32Bytes(3), oracle.sources.length, 1, tickHasDebt.length]);
    return { response: { nftId: nft, instructions: [...helpers, operate], addressLookupTableAddresses: [metadata.lookupTable] }, expectation: { owner, market: vm, config, state, metadata, oracle,
      position: { exists: true, nftId: nft, tick: p.tick, tickId: p.tickId }, newCol, newDebt, accounts } satisfies JupiterLendOperateExpectation };
  }
  const finalTickAfter = (p: JupiterPosition, id: number, colDelta: bigint, debtDelta: bigint) => {
    const { config, state } = vaultFacts(id), prices = jupiterVaultExchangePrices(config, state, decodeJupiterTokenReserve(bytes('liquidity.SOL.tokenReserve')),
      decodeJupiterTokenReserve(bytes(id === 1 ? 'liquidity.USDC.tokenReserve' : 'liquidity.USDT.tokenReserve')), state.lastUpdateTimestamp + 60n);
    const a = jupiterPositionAmounts(p, prices, 9, 6), col = a.colRaw + colDelta * 10n ** 12n / prices.vaultSupplyExchangePrice;
    return jupiterFinalTick(col, a.netDebtRaw + debtDelta * 1000n * 10n ** 12n / prices.vaultBorrowExchangePrice);
  };
  it('accepts an EXACT repay and an EXACT withdraw on vault 1 nft 7 (tick 2210, tick_id 1), refusing the tick and tick-id accounts of anything else', () => {
    const p = decodeJupiterPosition(bytes('vault.1.position.7'));
    expect([p.tick, p.tickId, decodeJupiterTick(bytes('vault.1.tick.2210')).totalIds]).toEqual([2210, 1, 1]);
    for (const [newCol, newDebt] of [[0n, -ONE_USD], [-SOL / 100n, 0n]] as const) {
      const final = finalTickAfter(p, 1, newCol, newDebt), { response, expectation } = sdkResponse(1, 7, p, newCol, newDebt, final);
      const inspection = inspectJupiterLendOperate(response, expectation);
      expect([inspection.currentTick, inspection.finalTick, inspection.initPosition]).toEqual([2210, final, false]);
      expect(inspection.names[inspection.names.length - 1]).toBe('operate');
      const op = () => response.instructions[response.instructions.length - 1]!;
      expect(op().accounts[15]!.pubkey).toBe(jupiterLendPda.tickIdLiquidation(1, 2210, 1));
      for (const [index, pubkey] of [[13, jupiterLendPda.tick(1, MIN)], [15, jupiterLendPda.tickIdLiquidation(1, 2210, 0)], [15, jupiterLendPda.tickIdLiquidation(1, MIN, 0)],
        [13, jupiterLendPda.tick(1, 2613)]] as const) {
        const copy = JSON.parse(JSON.stringify(response)) as typeof response;
        copy.instructions[copy.instructions.length - 1]!.accounts[index]!.pubkey = pubkey;
        expect(() => inspectJupiterLendOperate(copy, expectation)).toThrow('JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
      }
    }
  });
  it('accepts a supply on the real supply-only vault 2 nft 1 (INIT tick, tick_id 1) from MIN_TICK with tick id 0, and refuses the stored tick_id', () => {
    const p = decodeJupiterPosition(bytes('vault.2.position.1'));
    const { response, expectation } = sdkResponse(2, 1, p, SOL / 10n, 0n, MIN);
    const inspection = inspectJupiterLendOperate(response, expectation);
    expect([inspection.currentTick, inspection.finalTick, inspection.names]).toEqual([MIN, MIN, ['operate']]);
    const stored = JSON.parse(JSON.stringify(response)) as typeof response;
    stored.instructions[0]!.accounts[15]!.pubkey = jupiterLendPda.tickIdLiquidation(2, MIN, 1);
    expect(() => inspectJupiterLendOperate(stored, expectation)).toThrow('JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
  });
  it('accepts the topmost-tick tick_has_debt selection (a position on vault 1\'s topmost tick 2715)', () => {
    const state = decodeJupiterVaultState(bytes('vault.1.state')), top = decodeJupiterTick(bytes('vault.1.tick.2715'));
    expect([state.topmostTick, top.totalIds]).toEqual([2715, 4]);
    const p = { ...decodeJupiterPosition(bytes('vault.1.position.7')), tick: 2715, tickId: 4 };
    const final = finalTickAfter(p, 1, 0n, -ONE_USD), { response, expectation } = sdkResponse(1, 7, p, 0n, -ONE_USD, final, [arrayOf(2715), Math.min(15, arrayOf(2715) + 1)]);
    const inspection = inspectJupiterLendOperate(response, expectation);
    expect(inspection.currentTick).toBe(2715);
    const op = response.instructions[response.instructions.length - 1]!, data = fromBase64(op.data, 1024);
    expect(data[48]).toBe(new Set([arrayOf(final), arrayOf(2715), arrayOf(2715) + 1]).size);
    expect(op.accounts.slice(-data[48]!).map(a => a.pubkey)).toContain(jupiterLendPda.tickHasDebt(1, arrayOf(2715) + 1));
    expect(jupiterLendPositionTokenAccount(owner, 1, 7)).toBe(op.accounts[12]!.pubkey);
  });
});
