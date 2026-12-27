// SPDX-License-Identifier: AGPL-3.0-only
import { sha256 } from '@noble/hashes/sha2.js';
import { KAMINO_LEND_MAINNET, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, SOLANA_LENDING_SYSTEM } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, base58Encode, decodeLookupTable, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU64,
  verifyEd25519, type LookupTables, type MessageV0, type SolanaInstruction } from './solana.js';
import { LIGHTHOUSE_PROGRAM } from './solana-wallet-change.js';
import { evaluateMockedLighthouse } from './lighthouse-mock.js';
import { decodeKaminoObligation, decodeKaminoReserve, kaminoFarmUserStateAddress, kaminoMarketAuthority, kaminoObligationAddress, kaminoReserveTotalSupplySf,
  kaminoUserMetadataAddress, KAMINO_DEFAULT_PUBKEY, type DecodedKaminoObligation, type DecodedKaminoReserve } from './kamino-lend.js';
import { KAMINO_FARMS_ACCOUNTS, SOLANA_CLOCK_SYSVAR } from './kamino-farms.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a MOCKED deterministic Solana mainnet-beta cluster with Kamino Lend for tests and the offline browser
 * harness (closed replay, in process; nothing reaches a network). It is seeded with REAL mainnet-beta bytes of the Main Market, its SOL/USDC/USDT
 * reserves and the market lookup table (PUBLIC_READ_ONLY, slot 475,207,078; test/fixtures/kamino-mainnet-accounts.json holds them whole), plus wallets,
 * token accounts and obligations written by the helpers below. It interprets the exact compiled v0 message: compute budget and fees, System transfer,
 * Associated Token Account CreateIdempotent, SPL SyncNative / CloseAccount, and an emulation of KLend init_user_metadata, init_obligation,
 * init_obligation_farms_for_reserve, refresh_reserve, refresh_obligation and the V2 deposit / borrow / repay / withdraw on the in-memory accounts, with
 * the account, refresh, liquidity (net of the withdraw queue), cap and loan-to-value checks the program makes (independently re-derived, not FloFi's
 * builders), KLend's deposit rounding (it takes ceil(cTokens x rate) <= amount) and Anchor `init` on a pre-funded address (only the shortfall is paid).
 * Interest accrues only when a test asks (`accrue`, `accrueOnRefreshBps`, `accrueBeforeLandingBps`); `beforeSimulate` lets a test move shared state
 * between FloFi's read and its simulation (other users' activity). Nothing here is public evidence.
 */
const K = KAMINO_LEND_PROGRAM, S = SOLANA_LENDING_SYSTEM, KLEND = K.klend, NONE = KAMINO_DEFAULT_PUBKEY, ONE = 1n << 60n, U64_MAX = (1n << 64n) - 1n;
const WSOL = 'So11111111111111111111111111111111111111112', BPF = 'BPFLoaderUpgradeab1e11111111111111111111111';
const DECIMALS: Readonly<Record<string, number>> = Object.freeze(Object.fromEntries(KAMINO_LEND_MAINNET.markets.flatMap(m => m.product === 'KAMINO_RESERVE' ? [[m.asset.mint, m.asset.decimals]] : [])));
/**
 * The cluster's rent-exempt minimum, (128 + size) x 5,080 lamports: the rate of mainnet-beta accounts created in 2026-11 (research captures: an obligation
 * holds 17,637,760 = 3,472 x 5,080, a user metadata 5,892,800, a farm user state 5,323,840). Older accounts in the snapshot still hold the 6,960 rate.
 */
export const mockedKaminoRent = (size: number): bigint => BigInt(128 + size) * 5_080n;
const TOKEN_RENT = mockedKaminoRent(165);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const utf8 = (text: string) => new TextEncoder().encode(text);
export type MockedKaminoAccount = { lamports: bigint; owner: string; data: Uint8Array; executable?: boolean };
type Store = Map<string, MockedKaminoAccount>;
type Landed = { signature: string; slot: number; height: number; bytes: string; err: unknown; fee: bigint; keys: string[]; loaded: { writable: string[]; readonly: string[] };
  pre: bigint[]; post: bigint[]; preTokens: unknown[]; postTokens: unknown[]; logs: string[]; units: number; finalizedAt: number };
export type MockedKaminoOptions = {
  /** A wrong RPC cluster (genesis hash) for wrong-network tests. */ readonly genesisHash?: string;
  readonly send?: 'OK' | 'RPC_ERROR_AFTER_LANDING' | 'RPC_ERROR_DROPPED' | 'DROPPED'; readonly confirmationDelay?: number;
  /** simulateTransaction reports a program failure (landing is unaffected). */ readonly failSimulation?: boolean;
  /** getBlock answers as for a skipped (or not yet finalized) slot: no absence can be proven. */ readonly blocksUnavailable?: boolean;
  /** The simulator does not debit the fee from the payer (some RPCs). */ readonly simulateWithoutFee?: boolean;
  /** Interest (bps of every reserve's cumulative borrow rate) accrued once, between Review and landing. */ readonly accrueBeforeLandingBps?: bigint;
  /** Interest (bps) a reserve accrues at its first refresh_reserve in a slot, as the program accrues since the last update (simulations included). */
  readonly accrueOnRefreshBps?: bigint;
  /** Called before every simulateTransaction with its 1-based count (1 = FloFi's compute probe): a test changes shared state between read and simulation. */
  readonly beforeSimulate?: (simulation: number) => void;
  /** Reserves whose refresh_reserve fails (oracle price too old). */ readonly stalePriceReserves?: readonly string[];
  /** getProgramAccounts is served (default) or denied like FloFi's allowlisted transport. */ readonly programAccounts?: 'SERVED' | 'DENIED';
  /** Edit what simulateTransaction returns (adversarial RPC tests): the requested addresses and their encoded post-states. */
  readonly tamperSimulation?: (result: { addresses: readonly string[]; accounts: (Record<string, unknown> | null)[] }) => void;
  /** Real account snapshot to seed instead of the embedded one (address → owner, lamports, base64 data). */
  readonly accounts?: Readonly<Record<string, { readonly owner: string; readonly lamports: string; readonly data: string }>> };
export type MockedKaminoSeededObligation = { readonly id?: number; readonly tag?: number; readonly elevationGroup?: number; readonly referrer?: string; readonly market?: string;
  /** Liquidity (raw units, converted at the reserve's exchange rate) or exact cToken units. */
  readonly deposits?: readonly { readonly reserve: string; readonly liquidity?: bigint; readonly collateral?: bigint }[];
  /** Debt in raw liquidity units at the reserve's current cumulative borrow rate. */ readonly borrows?: readonly { readonly reserve: string; readonly amount: bigint }[];
  /** Create the obligation's farm user states for the farms its deposits and borrows touch (default true). */ readonly farms?: boolean;
  /** An explicit address (a position that is not this owner's PDA). */ readonly address?: string };

class MockFailure extends Error { constructor(readonly custom: unknown, readonly log: string) { super(log); } }
const custom = (index: number, code: number | string, name: string): MockFailure =>
  new MockFailure({ InstructionError: [index, typeof code === 'number' ? { Custom: code } : code] }, `Program log: MOCKED ${name}`);

// ---------------------------------------------------------------------------------------------------------------- byte helpers (mock-local encoders)
const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const putU64 = (d: Uint8Array, at: number, v: bigint) => view(d).setBigUint64(at, v, true);
const putU128 = (d: Uint8Array, at: number, v: bigint) => { putU64(d, at, v & U64_MAX); putU64(d, at + 8, v >> 64n); };
const putU256 = (d: Uint8Array, at: number, v: bigint) => { for (let i = 0; i < 4; i++) putU64(d, at + 8 * i, v >> BigInt(64 * i) & U64_MAX); };
const putKey = (d: Uint8Array, at: number, key: string) => d.set(publicKeyBytes(key), at);
const disc = (h: string) => Buffer.from(h, 'hex');
function tokenData(mint: string, owner: string, amount: bigint, native: boolean): Uint8Array {
  const d = new Uint8Array(165); putKey(d, 0, mint); putKey(d, 32, owner); putU64(d, 64, amount); d[108] = 1;
  if (native) { view(d).setUint32(109, 1, true); putU64(d, 113, TOKEN_RENT); }
  return d;
}
/** A stake as `initialize_user` of the Farms program leaves it for an obligation (`UserState`): delegated, its owner the obligation's, and nothing earned. */
const writeFarmUserState = (d: Uint8Array, farm: string, owner: string, obligation: string) => {
  d.set(sha256(utf8('account:UserState')).subarray(0, 8), 0); putKey(d, 16, farm); putKey(d, 48, owner); d[80] = 1; putKey(d, 480, obligation);
};
const tokenOf = (a: MockedKaminoAccount | undefined) => a && a.owner === S.token && a.data.length === 165 ?
  { mint: base58Encode(a.data.subarray(0, 32)), owner: base58Encode(a.data.subarray(32, 64)), amount: readU64(a.data, 64), state: a.data[108]! } : null;

type SnapshotAccount = { readonly owner: string; readonly lamports: string; readonly size: number; readonly runs: readonly (readonly [number, string])[] };
/** The embedded snapshot (sparse runs of the real bytes), expanded. */
export function mockedKaminoSnapshot(): Record<string, { owner: string; lamports: string; data: string }> {
  return Object.fromEntries(Object.entries(SNAPSHOT_ACCOUNTS).map(([address, a]) => {
    const data = new Uint8Array(a.size);
    for (const [offset, run] of a.runs) data.set(Buffer.from(run, 'base64'), offset);
    return [address, { owner: a.owner, lamports: a.lamports, data: Buffer.from(data).toString('base64') }];
  }));
}
export const MOCKED_KAMINO_SNAPSHOT_SLOT = 475_207_078;

export function createMockedKaminoChain(options: MockedKaminoOptions = {}) {
  const profile = KAMINO_LEND_MAINNET, market = KAMINO_MAIN_MARKET.address, lma = kaminoMarketAuthority(market);
  const state = { slot: MOCKED_KAMINO_SNAPSHOT_SLOT + 120, blockHeight: 453_400_000, accounts: new Map() as Store, transactions: new Map<string, Landed>(), sent: [] as string[],
    simulations: 0, accrued: false };
  const put = (s: Store, key: string, account: MockedKaminoAccount) => { s.set(key, { ...account, data: Uint8Array.from(account.data) }); };
  for (const program of [KLEND, K.farms, K.scope, S.token, S.token2022, S.associatedToken, S.system, S.computeBudget, S.addressLookupTable])
    put(state.accounts, program, { lamports: 1_141_440n, owner: program === S.system ? 'NativeLoader1111111111111111111111111111111' : BPF, data: new Uint8Array(36), executable: true });
  for (const [address, a] of Object.entries(options.accounts ?? mockedKaminoSnapshot())) put(state.accounts, address, { lamports: BigInt(a.lamports), owner: a.owner, data: fromBase64(a.data, 1_000_000) });
  const reserveKeys = [...state.accounts].filter(([, a]) => a.owner === KLEND && a.data.length === K.accounts.reserve.size).map(([k]) => k);
  // Supply vaults hold the reserve's available liquidity; mints exist for the ATA program's checks.
  for (const key of reserveKeys) {
    const r = decodeKaminoReserve(state.accounts.get(key)!.data), native = r.liquidity.mint === WSOL;
    put(state.accounts, r.liquidity.supplyVault, { lamports: TOKEN_RENT + (native ? r.liquidity.availableAmount : 0n), owner: S.token,
      data: tokenData(r.liquidity.mint, lma, r.liquidity.availableAmount, native) });
    put(state.accounts, r.liquidity.feeVault, { lamports: TOKEN_RENT, owner: S.token, data: tokenData(r.liquidity.mint, lma, 0n, native) });
    if (!state.accounts.has(r.liquidity.mint)) {
      const mint = new Uint8Array(82); mint[44] = r.liquidity.mintDecimals; mint[45] = 1;
      put(state.accounts, r.liquidity.mint, { lamports: 1_461_600n, owner: S.token, data: mint });
    }
  }
  const blockhashOf = (height: number) => base58Encode(sha256(utf8('kamino-blockhash:' + height)));
  const issued = new Map<string, number>();
  const clone = (s: Store): Store => new Map([...s].map(([k, v]) => [k, { ...v, data: Uint8Array.from(v.data) }]));
  const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, S.token, S.associatedToken);

  // ------------------------------------------------------------------------------------------------ reserve / obligation byte access
  const reserveOf = (s: Store, key: string) => { const a = s.get(key); return a && a.owner === KLEND && a.data.length === K.accounts.reserve.size ? decodeKaminoReserve(a.data) : null; };
  const obligationOf = (s: Store, key: string) => { const a = s.get(key); return a && a.owner === KLEND && a.data.length === K.accounts.obligation.size ? decodeKaminoObligation(a.data) : null; };
  const writeReserve = (s: Store, key: string, patch: { available?: bigint; borrowedSf?: bigint; mintSupply?: bigint; cumulative?: bigint; slot?: bigint }) => {
    const d = s.get(key)!.data;
    if (patch.available !== undefined) putU64(d, 224, patch.available);
    if (patch.borrowedSf !== undefined) putU128(d, 232, patch.borrowedSf < 0n ? 0n : patch.borrowedSf);
    if (patch.cumulative !== undefined) putU256(d, 296, patch.cumulative);
    if (patch.mintSupply !== undefined) putU64(d, 2592, patch.mintSupply);
    if (patch.slot !== undefined) { putU64(d, 16, patch.slot); d[24] = 0; d[25] = 63; }
  };
  const writeDeposit = (d: Uint8Array, index: number, reserve: string, amount: bigint) => {
    const at = 96 + 136 * index;
    if (amount === 0n) d.fill(0, at, at + 136); else { putKey(d, at, reserve); putU64(d, at + 32, amount); }
  };
  const writeBorrow = (d: Uint8Array, index: number, reserve: string, borrowedSf: bigint, cumulative: bigint) => {
    const at = 1208 + 200 * index;
    if (borrowedSf <= 0n) d.fill(0, at, at + 200); else { putKey(d, at, reserve); putU256(d, at + 32, cumulative); putU128(d, at + 88, borrowedSf); }
  };
  const writeObligationTotals = (s: Store, key: string) => {
    const d = s.get(key)!.data, o = decodeKaminoObligation(d), totals = healthOf(s, o);
    putU128(d, 1192, totals.deposited); putU128(d, 2208, totals.adjustedDebt); putU128(d, 2240, totals.allowed); putU128(d, 2256, totals.unhealthy);
    d[2287] = o.borrows.length ? 1 : 0; d[24] = 1;
  };
  const totalSf = (r: DecodedKaminoReserve) => kaminoReserveTotalSupplySf(r);
  const priceUsdSf = (r: DecodedKaminoReserve, amountSf: bigint) => amountSf * r.liquidity.marketPriceSf / (10n ** BigInt(r.liquidity.mintDecimals) << 60n);
  /** The program's view of an obligation: deposits, allowed (LTV) and unhealthy (liquidation) values, borrow-factor-adjusted debt (USD x 2^60). */
  function healthOf(s: Store, o: DecodedKaminoObligation) {
    let deposited = 0n, allowed = 0n, unhealthy = 0n, adjustedDebt = 0n;
    for (const dep of o.deposits) {
      const r = reserveOf(s, dep.reserve)!, value = priceUsdSf(r, r.collateral.mintTotalSupply ? dep.depositedAmount * totalSf(r) / r.collateral.mintTotalSupply : 0n);
      deposited += value; allowed += value * BigInt(r.config.loanToValuePct) / 100n; unhealthy += value * BigInt(r.config.liquidationThresholdPct) / 100n;
    }
    for (const b of o.borrows) {
      const r = reserveOf(s, b.reserve)!, debt = b.borrowedAmountSf * r.liquidity.cumulativeBorrowRateBsf / b.cumulativeBorrowRateBsf;
      adjustedDebt += priceUsdSf(r, debt) * (r.config.borrowFactorPct > 100n ? r.config.borrowFactorPct : 100n) / 100n;
    }
    return { deposited, allowed, unhealthy, adjustedDebt };
  }

  // ------------------------------------------------------------------------------------------------ execution
  type Ctx = { refreshedReserves: Set<string>; refreshedObligations: Set<string>; units: number; logs: string[] };
  function moveTokens(s: Store, from: string, to: string, amount: bigint, index: number, authority: string) {
    const a = s.get(from), b = s.get(to), ta = tokenOf(a), tb = tokenOf(b);
    if (!a || !b || !ta || !tb || ta.mint !== tb.mint) throw custom(index, 3, 'token MintMismatch');
    if (ta.owner !== authority) throw custom(index, 4, 'token OwnerMismatch');
    if (ta.state !== 1 || tb.state !== 1) throw custom(index, 17, 'token AccountFrozen');
    if (ta.amount < amount) throw custom(index, 1, 'token InsufficientFunds');
    putU64(a.data, 64, ta.amount - amount); putU64(b.data, 64, tb.amount + amount);
    if (ta.mint === WSOL) { a.lamports -= amount; b.lamports += amount; }
  }
  function debit(s: Store, key: string, lamports: bigint, index: number) {
    const a = s.get(key);
    if (!a || a.lamports < lamports) throw custom(index, 1, 'system InsufficientFunds');
    a.lamports -= lamports;
  }
  /** Anchor `init`: create the account, or for a pre-funded System address with no data transfer only the shortfall, then allocate and assign. */
  function createAccount(s: Store, payer: string, key: string, owner: string, data: Uint8Array, index: number) {
    const existing = s.get(key), rent = mockedKaminoRent(data.length);
    if (existing && (existing.owner !== S.system || existing.data.length || existing.executable)) throw custom(index, 0, 'account AlreadyInUse');
    const prior = existing?.lamports ?? 0n, shortfall = prior >= rent ? 0n : rent - prior;
    debit(s, payer, shortfall, index); s.set(key, { lamports: prior + shortfall, owner, data });
  }
  /** The program's freely available liquidity: available minus the withdraw queue's cTokens at the exchange rate. */
  const freeOf = (r: DecodedKaminoReserve) => {
    const queued = r.collateral.mintTotalSupply ? r.queuedCollateralAmount * totalSf(r) / (r.collateral.mintTotalSupply << 60n) : 0n;
    return r.liquidity.availableAmount > queued ? r.liquidity.availableAmount - queued : 0n;
  };
  function klend(s: Store, ix: SolanaInstruction, index: number, ctx: Ctx) {
    const a = (n: number) => ix.accounts[n]?.pubkey ?? '', signed = (n: number) => ix.accounts[n]?.isSigner === true, writable = (n: number) => ix.accounts[n]?.isWritable === true;
    const need = (ok: boolean, code: number, name: string) => { if (!ok) throw custom(index, code, `KLend ${name}`); };
    const name = hex(ix.data.subarray(0, 8)), I = K.instructions;
    const accounts = (n: number) => need(ix.accounts.length === n, 6006, 'InvalidAccountInput (account count)');
    const reserveAt = (n: number) => { const r = reserveOf(s, a(n)); need(r !== null && writable(n), 6006, 'InvalidAccountInput (reserve)'); need(r!.lendingMarket === market, 6006, 'InvalidAccountInput (market)'); return r!; };
    const obligationAt = (n: number) => { const o = obligationOf(s, a(n)); need(o !== null && writable(n), 6006, 'InvalidAccountInput (obligation)'); return o!; };
    const amountArg = () => { need(ix.data.length === 16, 6005, 'InvalidInstructionData'); const v = readU64(ix.data, 8); need(v > 0n, 6008, 'InvalidAmount'); return v; };
    const farmsOk = (r: DecodedKaminoReserve, obligation: string, kind: 'COLLATERAL' | 'DEBT', at: number, programAt = at + 2) => {
      const farm = kind === 'COLLATERAL' ? r.farmCollateral : r.farmDebt;
      if (farm === NONE) need(a(at) === KLEND && a(at + 1) === KLEND, 6006, 'InvalidAccountInput (farm placeholders)');
      else {
        need(a(at + 1) === farm && writable(at + 1) && a(at) === kaminoFarmUserStateAddress(farm, obligation) && writable(at), 6100, 'FarmAccountsMissing');
        const user = s.get(a(at)); need(user !== undefined && user.owner === K.farms && user.data.length === K.farmUserStateSize, 6101, 'FarmUserStateUninitialized');
      }
      need(a(programAt) === K.farms, 6006, 'InvalidAccountInput (farms program)');
    };
    const fresh = (reserve: string, obligation?: string) => {
      need(ctx.refreshedReserves.has(reserve), 6030, 'ReserveStale');
      if (obligation) need(ctx.refreshedObligations.has(obligation), 6031, 'ObligationStale');
    };
    const vaultOk = (r: DecodedKaminoReserve, mintAt: number, tokenProgramAt: number) => {
      need(a(mintAt) === r.liquidity.mint && a(tokenProgramAt) === r.liquidity.tokenProgram, 6006, 'InvalidAccountInput (liquidity mint/program)');
    };
    if (name === I.initUserMetadata) {
      accounts(6); need(signed(0) && signed(1), 6006, 'MissingSigner'); need(ix.data.length === 40, 6005, 'InvalidInstructionData');
      need(a(2) === kaminoUserMetadataAddress(a(0)) && a(3) === KLEND && a(4) === S.rent && a(5) === S.system, 6006, 'InvalidAccountInput (user metadata)');
      const d = new Uint8Array(K.accounts.userMetadata.size); d.set(disc(K.accounts.userMetadata.discriminator), 0); d.set(ix.data.subarray(8, 40), 48); putU64(d, 40, 255n);
      putKey(d, 80, a(0)); createAccount(s, a(1), a(2), KLEND, d, index); ctx.units += 12_000; return;
    }
    if (name === I.initObligation) {
      accounts(9); need(signed(0) && signed(1), 6006, 'MissingSigner'); need(ix.data.length === 10 && ix.data[8] === 0, 6005, 'InvalidInstructionData (tag)');
      need(a(3) === market && a(4) === NONE && a(5) === NONE && a(2) === kaminoObligationAddress(a(0), a(3), ix.data[9]!), 6006, 'InvalidAccountInput (obligation seeds)');
      const meta = s.get(a(6)); need(a(6) === kaminoUserMetadataAddress(a(0)) && meta?.owner === KLEND, 6006, 'InvalidAccountInput (user metadata)');
      const d = new Uint8Array(K.accounts.obligation.size); d.set(disc(K.accounts.obligation.discriminator), 0); putU64(d, 16, BigInt(state.slot)); d[24] = 1;
      putKey(d, 32, market); putKey(d, 64, a(0)); d.set(meta!.data.subarray(8, 40), 2288); createAccount(s, a(1), a(2), KLEND, d, index); ctx.units += 14_000; return;
    }
    if (name === I.initObligationFarmsForReserve) {
      accounts(11); need(signed(0), 6006, 'MissingSigner'); need(ix.data.length === 9 && ix.data[8]! <= 1, 6005, 'InvalidInstructionData (mode)');
      const o = obligationAt(2), r = reserveAt(4), farm = ix.data[8] === 0 ? r.farmCollateral : r.farmDebt;
      need(o.owner === a(1) && a(3) === lma && a(5) === farm && farm !== NONE && a(6) === kaminoFarmUserStateAddress(farm, a(2)) && a(7) === market && a(8) === K.farms,
        6006, 'InvalidAccountInput (farms)');
      const d = new Uint8Array(K.farmUserStateSize); writeFarmUserState(d, farm, o.owner, a(2));
      createAccount(s, a(0), a(6), K.farms, d, index); ctx.units += 32_000; return;
    }
    if (name === I.refreshReserve) {
      accounts(6); const r = reserveAt(0), t = r.config.tokenInfo, oracle = (key: string) => key === NONE ? KLEND : key;
      need(a(1) === r.lendingMarket && a(2) === oracle(t.pythPrice) && a(3) === oracle(t.switchboardPriceAggregator) && a(4) === oracle(t.switchboardTwapAggregator) &&
        a(5) === oracle(t.scopePriceFeed), 6006, 'InvalidAccountInput (oracles)');
      if (options.stalePriceReserves?.includes(a(0))) throw custom(index, 6018, 'PriceTooOld');
      if (options.accrueOnRefreshBps && r.lastUpdateSlot < BigInt(state.slot)) accrueReserve(s, a(0), options.accrueOnRefreshBps);
      writeReserve(s, a(0), { slot: BigInt(state.slot) }); ctx.refreshedReserves.add(a(0)); ctx.units += 26_000; return;
    }
    if (name === I.refreshObligation) {
      const o = obligationAt(1); need(a(0) === o.lendingMarket, 6006, 'InvalidAccountInput (market)');
      const expected = [...o.deposits.map(d => d.reserve), ...o.borrows.map(b => b.reserve)];
      need(ix.accounts.length === 2 + expected.length && expected.every((key, i) => a(2 + i) === key && writable(2 + i)), 6006, 'InvalidAccountInput (remaining accounts)');
      for (const key of expected) fresh(key);
      const d = s.get(a(1))!.data;
      for (const b of o.borrows) { const r = reserveOf(s, b.reserve)!; writeBorrow(d, b.index, b.reserve, b.borrowedAmountSf * r.liquidity.cumulativeBorrowRateBsf / b.cumulativeBorrowRateBsf, r.liquidity.cumulativeBorrowRateBsf); }
      writeObligationTotals(s, a(1)); d[24] = 0; putU64(d, 16, BigInt(state.slot)); ctx.refreshedObligations.add(a(1)); ctx.units += 18_000 + 4_000 * expected.length; return;
    }
    const isDeposit = name === I.depositV2, isBorrow = name === I.borrowV2, isRepay = name === I.repayV2, isWithdraw = name === I.withdrawV2;
    if (!isDeposit && !isBorrow && !isRepay && !isWithdraw) throw custom(index, 101, 'InstructionFallbackNotFound');
    const amount = amountArg(), obligationKey = a(1), o = obligationAt(1), d = s.get(obligationKey)!.data;
    need(signed(0) && o.owner === a(0), 6006, 'InvalidObligationOwner'); need(a(2) === market && o.lendingMarket === market, 6006, 'InvalidAccountInput (market)');
    if (isDeposit) {
      accounts(17); const r = reserveAt(4); fresh(a(4), obligationKey); vaultOk(r, 5, 12);
      need(a(3) === lma && a(6) === r.liquidity.supplyVault && a(7) === r.collateral.mint && a(8) === r.collateral.supplyVault && a(10) === KLEND && a(11) === S.token &&
        a(13) === S.instructions, 6006, 'InvalidAccountInput (deposit accounts)');
      farmsOk(r, obligationKey, 'COLLATERAL', 14);
      // compute_depositable_amount_and_minted_collateral: floor(amount x supply / total) cTokens for ceil(cTokens x total / supply) <= amount liquidity.
      const collateral = amount * r.collateral.mintTotalSupply * ONE / totalSf(r), taken = (collateral * totalSf(r) + (r.collateral.mintTotalSupply << 60n) - 1n) / (r.collateral.mintTotalSupply << 60n);
      need(collateral > 0n && taken <= amount, 6008, 'DepositAmountTooSmall');
      need((totalSf(r) >> 60n) + taken <= r.config.depositLimit, 6052, 'DepositLimitExceeded');
      moveTokens(s, a(9), r.liquidity.supplyVault, taken, index, a(0));
      writeReserve(s, a(4), { available: r.liquidity.availableAmount + taken, mintSupply: r.collateral.mintTotalSupply + collateral });
      const slot = o.deposits.find(x => x.reserve === a(4)) ?? { index: [...Array(8).keys()].find(i => !o.deposits.some(x => x.index === i)) ?? -1, depositedAmount: 0n };
      need(slot.index >= 0, 6041, 'ObligationDepositsFull');
      writeDeposit(d, slot.index, a(4), slot.depositedAmount + collateral); ctx.units += 72_000;
    } else if (isBorrow) {
      accounts(15); const r = reserveAt(4); fresh(a(4), obligationKey); vaultOk(r, 5, 10);
      need(a(3) === lma && a(6) === r.liquidity.supplyVault && a(7) === r.liquidity.feeVault && a(9) === KLEND && a(11) === S.instructions, 6006, 'InvalidAccountInput (borrow accounts)');
      farmsOk(r, obligationKey, 'DEBT', 12);
      need(amount <= freeOf(r), 6012, 'InsufficientLiquidity');
      need((r.liquidity.borrowedAmountSf >> 60n) + amount <= r.config.borrowLimit, 6053, 'BorrowLimitExceeded');
      const cap = BigInt(r.config.utilizationLimitBlockBorrowingAbovePct);
      need(cap === 0n || (r.liquidity.borrowedAmountSf + (amount << 60n)) * 100n <= cap * totalSf(r), 6054, 'BorrowingAboveUtilizationRateDisabled');
      moveTokens(s, r.liquidity.supplyVault, a(8), amount, index, lma);
      writeReserve(s, a(4), { available: r.liquidity.availableAmount - amount, borrowedSf: r.liquidity.borrowedAmountSf + (amount << 60n) });
      const existing = o.borrows.find(x => x.reserve === a(4)), slot = existing?.index ?? [...Array(5).keys()].find(i => !o.borrows.some(x => x.index === i)) ?? -1;
      need(slot >= 0, 6042, 'ObligationBorrowsFull');
      writeBorrow(d, slot, a(4), (existing?.borrowedAmountSf ?? 0n) + (amount << 60n), r.liquidity.cumulativeBorrowRateBsf);
      const health = healthOf(s, decodeKaminoObligation(d));
      need(health.adjustedDebt <= health.allowed, 6016, 'BorrowTooLarge'); ctx.units += 64_000;
    } else if (isRepay) {
      accounts(13); const r = reserveAt(3); fresh(a(3), obligationKey); vaultOk(r, 4, 7);
      need(a(5) === r.liquidity.supplyVault && a(8) === S.instructions && a(11) === lma, 6006, 'InvalidAccountInput (repay accounts)');
      farmsOk(r, obligationKey, 'DEBT', 9, 12);
      const b = o.borrows.find(x => x.reserve === a(3)); need(b !== undefined, 6024, 'NoDebt');
      const settle = amount === U64_MAX || (amount << 60n) >= b!.borrowedAmountSf ? b!.borrowedAmountSf : amount << 60n, paid = (settle + ONE - 1n) >> 60n;
      moveTokens(s, a(6), r.liquidity.supplyVault, paid, index, a(0));
      writeReserve(s, a(3), { available: r.liquidity.availableAmount + paid, borrowedSf: r.liquidity.borrowedAmountSf - settle });
      writeBorrow(d, b!.index, a(3), b!.borrowedAmountSf - settle, b!.cumulativeBorrowRateBsf); ctx.units += 52_000;
    } else {
      accounts(17); const r = reserveAt(4); fresh(a(4), obligationKey); vaultOk(r, 5, 12);
      need(a(3) === lma && a(6) === r.collateral.supplyVault && a(7) === r.collateral.mint && a(8) === r.liquidity.supplyVault && a(10) === KLEND && a(11) === S.token &&
        a(13) === S.instructions, 6006, 'InvalidAccountInput (withdraw accounts)');
      farmsOk(r, obligationKey, 'COLLATERAL', 14);
      const dep = o.deposits.find(x => x.reserve === a(4)); need(dep !== undefined, 6025, 'NoDeposit');
      need(amount !== U64_MAX || o.borrows.length === 0, 6026, 'WithdrawAllWithDebt (MOCKED: max-allowed withdraw not modeled)');
      const collateral = amount === U64_MAX ? dep!.depositedAmount : amount; need(collateral <= dep!.depositedAmount, 6021, 'WithdrawTooLarge');
      const liquidity = collateral * totalSf(r) / (r.collateral.mintTotalSupply << 60n);
      need(liquidity > 0n && liquidity <= freeOf(r), 6012, 'InsufficientLiquidity');
      moveTokens(s, r.liquidity.supplyVault, a(9), liquidity, index, lma);
      writeReserve(s, a(4), { available: r.liquidity.availableAmount - liquidity, mintSupply: r.collateral.mintTotalSupply - collateral });
      writeDeposit(d, dep!.index, a(4), dep!.depositedAmount - collateral);
      const health = healthOf(s, decodeKaminoObligation(d));
      need(health.adjustedDebt === 0n || health.adjustedDebt <= health.allowed, 6021, 'WithdrawTooLarge (loan to value)'); ctx.units += 74_000;
    }
    writeObligationTotals(s, obligationKey); ctx.refreshedObligations.delete(obligationKey);
  }
  /** Execute instructions against a store; returns an error object instead of throwing on program failure. */
  function execute(s: Store, instructions: SolanaInstruction[], payer: string, chargeFee: boolean, signers: number): { err: unknown; fee: bigint; units: number; logs: string[] } {
    let limit = 200_000, price = 0n;
    for (const i of instructions) if (i.programId === S.computeBudget) { if (i.data[0] === 2) limit = view(i.data).getUint32(1, true); if (i.data[0] === 3) price = readU64(i.data, 1); }
    const fee = 5000n * BigInt(signers) + (BigInt(limit) * price + 999_999n) / 1_000_000n, ctx: Ctx = { refreshedReserves: new Set(), refreshedObligations: new Set(), units: 300, logs: [] };
    const payerAccount = s.get(payer);
    if (!payerAccount || payerAccount.lamports < fee) return { err: 'InsufficientFundsForFee', fee, units: 0, logs: [] };
    if (chargeFee) payerAccount.lamports -= fee;
    try {
      instructions.forEach((i, index) => {
        if (ctx.units > limit) throw custom(Math.max(0, index - 1), 'ComputationalBudgetExceeded', 'compute budget exceeded');
        const a = (n: number) => i.accounts[n]?.pubkey ?? '';
        ctx.logs.push(`Program ${i.programId} invoke [1]`);
        if (i.programId === S.computeBudget) { ctx.units += 150; return; }
        if (i.programId === S.system) {
          if (i.data.length !== 12 || view(i.data).getUint32(0, true) !== 2 || !i.accounts[0]?.isSigner) throw custom(index, 'InvalidInstructionData', 'system');
          const n = readU64(i.data, 4); debit(s, a(0), n, index);
          const to = s.get(a(1)); if (to) to.lamports += n; else s.set(a(1), { lamports: n, owner: S.system, data: new Uint8Array() });
          ctx.units += 150; return;
        }
        if (i.programId === S.associatedToken) {
          if (i.data.length !== 1 || i.data[0] !== 1 || i.accounts.length !== 6) throw custom(index, 'InvalidInstructionData', 'ata');
          const [payerKey, account, wallet, mint, , program] = [0, 1, 2, 3, 4, 5].map(a);
          const m = s.get(mint!); if (!m || m.owner !== program || program !== S.token) throw custom(index, 'IncorrectProgramId', 'ata mint');
          if (associatedTokenAddress(wallet!, mint!, program!, S.associatedToken) !== account) throw custom(index, 'InvalidSeeds', 'ata seeds');
          ctx.units += 22_000;
          const existing = s.get(account!);
          if (existing && existing.data.length) {
            const t = tokenOf(existing); if (!t || t.owner !== wallet || t.mint !== mint) throw custom(index, 'InvalidOwner', 'ata owner'); return;
          }
          // A pre-funded address keeps its lamports; a native account's amount is its lamports above the rent-exempt reserve.
          const prior = existing?.lamports ?? 0n, rent = prior >= TOKEN_RENT ? 0n : TOKEN_RENT - prior;
          debit(s, payerKey!, rent, index);
          s.set(account!, { lamports: prior + rent, owner: S.token, data: tokenData(mint!, wallet!, mint === WSOL ? prior + rent - TOKEN_RENT : 0n, mint === WSOL) }); return;
        }
        if (i.programId === S.token) {
          const account = s.get(a(0)), t = tokenOf(account);
          if (!account || !t) throw custom(index, 'InvalidAccountData', 'token account');
          if (i.data.length === 1 && i.data[0] === 17) { if (t.mint !== WSOL) throw custom(index, 19, 'token NonNativeNotSupported'); putU64(account.data, 64, account.lamports - TOKEN_RENT); ctx.units += 3_000; return; }
          if (i.data.length === 1 && i.data[0] === 9) {
            if (t.owner !== a(2) || !i.accounts[2]?.isSigner) throw custom(index, 4, 'token OwnerMismatch');
            if (t.mint !== WSOL && t.amount !== 0n) throw custom(index, 11, 'token NonNativeHasBalance');
            const to = s.get(a(1)); if (!to) throw custom(index, 'InvalidAccountData', 'close destination');
            to.lamports += account.lamports; s.delete(a(0)); ctx.units += 3_000; return;
          }
          throw custom(index, 'InvalidInstructionData', 'token');
        }
        if (i.programId === KLEND) { klend(s, i, index, ctx); ctx.logs.push(`Program ${KLEND} success`); return; }
        if (i.programId === LIGHTHOUSE_PROGRAM) {
          // A wallet's Lighthouse assertion reads the account as the transaction left it; a failed assertion fails the whole transaction.
          const target = s.get(a(0)), t = tokenOf(target);
          try { evaluateMockedLighthouse(i.data, target ? { address: a(0), lamports: target.lamports, owner: target.owner, dataLength: target.data.length,
            token: t ? { mint: t.mint, owner: t.owner, amount: t.amount, delegate: null, delegatedAmount: 0n } : null } : null); }
          catch { throw custom(index, 6001, 'Lighthouse assertion failed'); }
          ctx.units += 2_000; return;
        }
        throw custom(index, 'UnsupportedProgramId', 'unsupported program');
      });
      if (ctx.units > limit) throw custom(instructions.length - 1, 'ComputationalBudgetExceeded', 'compute budget exceeded');
      // Rent rule: a writable System account with no data ends either empty or rent-exempt.
      const writable = new Set(instructions.flatMap(i => i.accounts.filter(m => m.isWritable).map(m => m.pubkey)));
      for (const [k, v] of s) if (writable.has(k) && v.owner === S.system && !v.data.length && !v.executable && v.lamports > 0n && v.lamports < mockedKaminoRent(0))
        throw new MockFailure({ InsufficientFundsForRent: { account_index: 0 } }, `MOCKED rent ${k}`);
      for (const [k, v] of s) if (v.lamports === 0n && !v.executable) s.delete(k);
    } catch (cause) {
      if (!(cause instanceof MockFailure)) throw cause;
      return { err: cause.custom, fee, units: ctx.units, logs: [...ctx.logs, cause.log] };
    }
    return { err: null, fee, units: ctx.units, logs: ctx.logs };
  }
  function tablesFor(s: Store, message: MessageV0): LookupTables | null {
    const tables: Record<string, string[]> = {};
    for (const lookup of message.lookups) {
      const account = s.get(lookup.table);
      if (!account || account.owner !== S.addressLookupTable) return null;
      const table = decodeLookupTable(account.data); if (!table.active) return null;
      tables[lookup.table] = table.addresses;
    }
    return tables;
  }
  function decode(txBase64: unknown) {
    const bytes = fromBase64(txBase64, 2048), { signatures, message } = parseTransaction(bytes), parsed = parseMessageV0(message), tables = tablesFor(state.accounts, parsed);
    return { bytes, signatures, message, parsed, tables, instructions: tables ? decompileMessageV0(parsed, tables) : null };
  }
  const keysOf = (parsed: MessageV0, tables: LookupTables) => {
    const writable = parsed.lookups.flatMap(l => l.writable.map(i => tables[l.table]![i]!)), readonly = parsed.lookups.flatMap(l => l.readonly.map(i => tables[l.table]![i]!));
    return { keys: [...parsed.staticKeys, ...writable, ...readonly], writable, readonly };
  };
  function encoded(s: Store, k: string): Record<string, unknown> | null {
    const a = s.get(k);
    if (!a) return null;
    return { lamports: Number(a.lamports) <= Number.MAX_SAFE_INTEGER ? Number(a.lamports) : a.lamports.toString(), owner: a.owner, data: [Buffer.from(a.data).toString('base64'), 'base64'],
      executable: a.executable === true, rentEpoch: 0, space: a.data.length };
  }
  function tokenBalances(s: Store, keys: string[]) {
    return keys.flatMap((k, accountIndex) => { const t = tokenOf(s.get(k));
      return t ? [{ accountIndex, mint: t.mint, owner: t.owner, programId: S.token, uiTokenAmount: { amount: t.amount.toString(), decimals: DECIMALS[t.mint] ?? 0 } }] : []; });
  }
  function accrueReserve(s: Store, key: string, bps: bigint) {
    const r = reserveOf(s, key)!;
    writeReserve(s, key, { cumulative: r.liquidity.cumulativeBorrowRateBsf * (10_000n + bps) / 10_000n, borrowedSf: r.liquidity.borrowedAmountSf * (10_000n + bps) / 10_000n });
  }
  function accrue(s: Store, bps: bigint) {
    for (const key of [...s].filter(([, a]) => a.owner === KLEND && a.data.length === K.accounts.reserve.size).map(([k]) => k)) accrueReserve(s, key, bps);
  }
  function land(txBase64: string): string {
    const d = decode(txBase64), signature = base58Encode(d.signatures[0]!);
    if (state.transactions.has(signature)) return signature;
    if (d.signatures.length !== d.parsed.header[0] || d.signatures.some((sig, i) => !verifyEd25519(sig, d.message, d.parsed.staticKeys[i]!)))
      throw Object.assign(new Error('Transaction signature verification failure'), { rpc: -32003 });
    const valid = issued.get(d.parsed.blockhash);
    if (valid === undefined || state.blockHeight > valid) throw Object.assign(new Error('Blockhash not found'), { rpc: -32002 });
    if (!d.tables || !d.instructions) throw Object.assign(new Error('Transaction loads an address table account that doesn\'t exist'), { rpc: -32602 });
    if (options.accrueBeforeLandingBps && !state.accrued) { accrue(state.accounts, options.accrueBeforeLandingBps); state.accrued = true; }
    const { keys, writable, readonly } = keysOf(d.parsed, d.tables);
    const before = clone(state.accounts), working = clone(state.accounts), result = execute(working, d.instructions, keys[0]!, true, d.parsed.header[0]);
    const final = result.err ? (() => { const s = clone(state.accounts); s.get(keys[0]!)!.lamports -= result.fee; return s; })() : working;
    state.accounts = final; state.slot += 1;
    const lamports = (s: Store) => keys.map(k => s.get(k)?.lamports ?? 0n);
    state.transactions.set(signature, { signature, slot: state.slot, height: state.blockHeight, bytes: txBase64, err: result.err, fee: result.fee, keys, loaded: { writable, readonly },
      pre: lamports(before), post: lamports(final), preTokens: tokenBalances(before, keys), postTokens: tokenBalances(final, keys), logs: result.logs, units: result.units,
      finalizedAt: state.blockHeight + (options.confirmationDelay ?? 0) });
    return signature;
  }
  const value = (v: unknown) => ({ context: { slot: state.slot, apiVersion: 'mocked' }, value: v });
  const minSlot = (config: unknown) => {
    const min = (config as { minContextSlot?: unknown } | undefined)?.minContextSlot;
    if (typeof min === 'number' && min > state.slot) throw Object.assign(new Error('Minimum context slot has not been reached'), { rpc: -32016 });
  };
  const matches = (a: MockedKaminoAccount, filters: unknown[]) => filters.every(raw => {
    const f = raw as { dataSize?: number; memcmp?: { offset: number; bytes: string } };
    if (f.dataSize !== undefined) return a.data.length === f.dataSize;
    if (f.memcmp) { const bytes = publicKeyBytes(f.memcmp.bytes); return hex(a.data.subarray(f.memcmp.offset, f.memcmp.offset + bytes.length)) === hex(bytes); }
    return false;
  });
  async function rpc(method: string, params: readonly unknown[]): Promise<unknown> {
    switch (method) {
      case 'getGenesisHash': return options.genesisHash ?? profile.genesisHash;
      case 'getSlot': return state.slot;
      case 'getBlockHeight': return state.blockHeight;
      case 'getMinimumBalanceForRentExemption': return Number(mockedKaminoRent(Number(params[0])));
      case 'getAccountInfo': minSlot(params[1]); return value(encoded(state.accounts, params[0] as string));
      case 'getMultipleAccounts': minSlot(params[1]); return value((params[0] as string[]).map(k => encoded(state.accounts, k)));
      case 'getProgramAccounts': {
        if (options.programAccounts === 'DENIED') throw new Error('SOLANA_RPC_METHOD_DENIED');
        const filters = ((params[1] as { filters?: unknown[] } | undefined)?.filters) ?? [];
        return [...state.accounts].filter(([, a]) => a.owner === params[0] && matches(a, filters)).map(([pubkey]) => ({ pubkey, account: encoded(state.accounts, pubkey) }));
      }
      case 'getLatestBlockhash': { const hash = blockhashOf(state.blockHeight); issued.set(hash, state.blockHeight + 150); return value({ blockhash: hash, lastValidBlockHeight: state.blockHeight + 150 }); }
      case 'getFeeForMessage': {
        const message = parseMessageV0(fromBase64(params[0])), valid = issued.get(message.blockhash), tables = tablesFor(state.accounts, message);
        if (valid === undefined || state.blockHeight > valid || !tables) return value(null);
        let limit = 200_000, price = 0n;
        for (const i of decompileMessageV0(message, tables)) if (i.programId === S.computeBudget) { if (i.data[0] === 2) limit = view(i.data).getUint32(1, true); if (i.data[0] === 3) price = readU64(i.data, 1); }
        return value(Number(5000n * BigInt(message.header[0]) + (BigInt(limit) * price + 999_999n) / 1_000_000n));
      }
      case 'simulateTransaction': {
        state.simulations++;
        options.beforeSimulate?.(state.simulations);
        const d = decode(params[0]), addresses = ((params[1] as { accounts?: { addresses?: string[] } })?.accounts?.addresses) ?? [];
        const valid = issued.get(d.parsed.blockhash);
        if (valid === undefined || state.blockHeight > valid) return value({ err: 'BlockhashNotFound', logs: [], unitsConsumed: 0, accounts: null });
        if (!d.instructions) return value({ err: 'AddressLookupTableNotFound', logs: [], unitsConsumed: 0, accounts: null });
        const s = clone(state.accounts), result = execute(s, d.instructions, d.parsed.staticKeys[0]!, !options.simulateWithoutFee, d.parsed.header[0]);
        const err = options.failSimulation ? { InstructionError: [0, { Custom: 6000 }] } : result.err;
        // Like mainnet-beta (2026-11-29, a Main Market SOL deposit): an account of the transaction that does not exist after it (the closed temporary
        // wSOL account, or one never created) comes back as a lamport-free, data-less System account, never null.
        const { keys } = keysOf(d.parsed, d.tables!), txKeys = new Set(keys);
        const posted = (k: string) => encoded(s, k) ?? (txKeys.has(k) ? { lamports: 0, owner: S.system, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 } : null);
        const out = { addresses, accounts: addresses.map(posted) };
        options.tamperSimulation?.(out);
        return value({ err, logs: ['Program log: MOCKED Kamino Lend simulation', ...result.logs], unitsConsumed: Math.max(1, result.units), accounts: out.accounts });
      }
      case 'sendTransaction': {
        state.sent.push(params[0] as string);
        if (options.send === 'DROPPED') return base58Encode(parseTransaction(fromBase64(params[0], 2048)).signatures[0]!);
        if (options.send === 'RPC_ERROR_DROPPED') throw Object.assign(new Error('Node is behind'), { rpc: -32005 });
        const signature = land(params[0] as string);
        if (options.send === 'RPC_ERROR_AFTER_LANDING') throw Object.assign(new Error('Request timed out'), { rpc: -32603 });
        return signature;
      }
      case 'getSignatureStatuses': return value((params[0] as string[]).map(sig => { const t = state.transactions.get(sig);
        return t ? { slot: t.slot, confirmations: null, err: t.err, confirmationStatus: state.blockHeight >= t.finalizedAt ? 'finalized' : 'confirmed' } : null; }));
      case 'getTransaction': {
        const t = state.transactions.get(params[0] as string);
        if (!t || state.blockHeight < t.finalizedAt) return null;
        return { slot: t.slot, blockTime: 1_795_920_000 + t.slot % 1000, version: 0, transaction: [t.bytes, 'base64'],
          meta: { err: t.err, fee: Number(t.fee), preBalances: t.pre.map(Number), postBalances: t.post.map(Number), preTokenBalances: t.preTokens, postTokenBalances: t.postTokens,
            loadedAddresses: t.loaded, innerInstructions: [], logMessages: ['Program log: MOCKED Kamino Lend', ...t.logs], computeUnitsConsumed: t.units } };
      }
      case 'getBlock': {
        // Instant finality: every slot up to the current one has a block (its height from a landed transaction, else counted back from the tip).
        const slot = Number(params[0]), t = [...state.transactions.values()].find(x => x.slot === slot);
        if (options.blocksUnavailable || !Number.isSafeInteger(slot) || slot > state.slot || !t && state.blockHeight - (state.slot - slot) < 0)
          throw Object.assign(new Error('Slot was skipped, or missing in long-term storage'), { rpc: -32007 });
        const height = t ? t.height : state.blockHeight - (state.slot - slot);
        return { blockHeight: height, blockTime: 1_795_920_000 + slot % 1000, parentSlot: slot - 1, blockhash: blockhashOf(height), previousBlockhash: blockhashOf(Math.max(0, height - 1)) };
      }
      case 'getSignaturesForAddress': {
        const config = (params[1] ?? {}) as { limit?: number; before?: string; until?: string }, limit = Math.min(1_000, Number(config.limit ?? 1_000));
        let listed = [...state.transactions.values()].filter(t => t.keys.includes(params[0] as string)).reverse();
        if (config.before) { const at = listed.findIndex(t => t.signature === config.before); listed = at < 0 ? [] : listed.slice(at + 1); }
        if (config.until) { const at = listed.findIndex(t => t.signature === config.until); if (at >= 0) listed = listed.slice(0, at); }
        return listed.slice(0, limit).map(t => ({ signature: t.signature, slot: t.slot, err: t.err, memo: null, blockTime: 1_795_920_000 + t.slot % 1000,
          confirmationStatus: state.blockHeight >= t.finalizedAt ? 'finalized' : 'confirmed' }));
      }
      default: throw new Error('SOLANA_RPC_METHOD_DENIED');
    }
  }

  // ------------------------------------------------------------------------------------------------ test setup helpers
  const now = () => state.accounts;
  function fundWallet(owner: string, lamports: bigint) { const a = now().get(owner); if (a) a.lamports = lamports; else now().set(owner, { lamports, owner: S.system, data: new Uint8Array() }); }
  /** The owner's canonical ATA holding `amount` (wSOL: a native account holding `amount` lamports above its rent). */
  function fundToken(owner: string, mint: string, amount: bigint): string {
    const address = ata(owner, mint);
    now().set(address, { lamports: TOKEN_RENT + (mint === WSOL ? amount : 0n), owner: S.token, data: tokenData(mint, owner, amount, mint === WSOL) });
    return address;
  }
  function seedUserMetadata(owner: string, input: { referrer?: string } = {}): string {
    const address = kaminoUserMetadataAddress(owner), d = new Uint8Array(K.accounts.userMetadata.size);
    d.set(disc(K.accounts.userMetadata.discriminator), 0); putKey(d, 8, input.referrer ?? NONE); putU64(d, 40, 255n); putKey(d, 80, owner);
    now().set(address, { lamports: mockedKaminoRent(d.length), owner: KLEND, data: d });
    return address;
  }
  function seedFarmUserState(farm: string, obligation: string, obligationOwner?: string): string {
    const address = kaminoFarmUserStateAddress(farm, obligation), d = new Uint8Array(K.farmUserStateSize);
    writeFarmUserState(d, farm, obligationOf(now(), obligation)?.owner ?? obligationOwner ?? NONE, obligation);
    now().set(address, { lamports: mockedKaminoRent(d.length), owner: K.farms, data: d });
    return address;
  }
  /**
   * The farm a reserve names, paying one token, the program's setting and the clock beside it: what an obligation's rewards are read from. `stake` and `unclaimed` are of the obligation given, whose stake
   * `seedObligation` opened. The rate is per second from the start of time, in whole base units.
   */
  function seedFarm(farm: string, obligation: string, input: { readonly mint: string; readonly decimals: number; readonly unix: number; readonly perSecond?: bigint; readonly since?: number; readonly available?: bigint; readonly totalStake?: bigint;
    readonly stake?: bigint; readonly unclaimed?: bigint; readonly feeBps?: bigint; readonly minimumClaimInterval?: bigint; readonly lastClaim?: bigint }): void {
    const { farm: F, config: C } = KAMINO_FARMS_ACCOUNTS, config = base58Encode(sha256(utf8('kamino-farms:config'))), d = new Uint8Array(F.size), c = new Uint8Array(C.size), clock = new Uint8Array(40), at = 192;
    d.set(disc(F.discriminator)); putKey(d, 40, config); putKey(d, at, input.mint); putU64(d, at + 32, BigInt(input.decimals)); putKey(d, at + 40, S.token); putU64(d, at + 152, input.available ?? U64_MAX);
    for (let i = 0; i < 20; i++) putU64(d, at + 160 + 16 * i, i ? U64_MAX : 0n);
    putU64(d, at + 168, input.perSecond ?? 0n); putU64(d, at + 480, input.minimumClaimInterval ?? 0n); putU64(d, at + 488, BigInt(input.since ?? input.unix)); putU64(d, 7_232, 1n); d[7_362] = 1;
    putU128(d, 7_408, input.totalStake ?? input.stake ?? 0n); putU64(d, 7_568, U64_MAX);
    c.set(disc(C.discriminator)); putU64(c, 40, input.feeBps ?? 0n); putU64(clock, 0, BigInt(state.slot)); putU64(clock, 32, BigInt(input.unix));
    // A farm the obligation never had a stake in has no account of it.
    if (!now().has(kaminoFarmUserStateAddress(farm, obligation)) && (input.stake || input.unclaimed)) seedFarmUserState(farm, obligation);
    const user = now().get(kaminoFarmUserStateAddress(farm, obligation));
    if (user) putU64(user.data, 248, input.unclaimed ?? 0n);
    if (user) { putU64(user.data, 328, input.lastClaim ?? 0n); putU128(user.data, 408, input.stake ?? 0n); }
    now().set(farm, { lamports: mockedKaminoRent(d.length), owner: K.farms, data: d }); now().set(config, { lamports: mockedKaminoRent(c.length), owner: K.farms, data: c });
    now().set(SOLANA_CLOCK_SYSVAR, { lamports: mockedKaminoRent(40), owner: 'Sysvar1111111111111111111111111111111111111', data: clock });
  }
  /** An obligation as the program leaves it (also its user metadata and, by default, its farm user states). Reserve totals are left as read. */
  function seedObligation(owner: string, input: MockedKaminoSeededObligation = {}): string {
    const obligationMarket = input.market ?? market, address = input.address ?? kaminoObligationAddress(owner, obligationMarket, input.id ?? 0);
    if (!now().has(kaminoUserMetadataAddress(owner))) seedUserMetadata(owner, input.referrer ? { referrer: input.referrer } : {});
    const d = new Uint8Array(K.accounts.obligation.size);
    d.set(disc(K.accounts.obligation.discriminator), 0); putU64(d, 8, BigInt(input.tag ?? 0)); putU64(d, 16, BigInt(state.slot - 10)); d[24] = 1;
    putKey(d, 32, obligationMarket); putKey(d, 64, owner); d[2285] = input.elevationGroup ?? 0; putKey(d, 2288, input.referrer ?? NONE);
    (input.deposits ?? []).forEach((dep, i) => {
      const r = reserveOf(now(), dep.reserve) ?? (() => { throw new Error('MOCK_RESERVE_MISSING'); })();
      writeDeposit(d, i, dep.reserve, dep.collateral ?? (dep.liquidity ?? 0n) * r.collateral.mintTotalSupply * ONE / totalSf(r));
      if (input.farms !== false && r.farmCollateral !== NONE) seedFarmUserState(r.farmCollateral, address, owner);
    });
    (input.borrows ?? []).forEach((b, i) => {
      const r = reserveOf(now(), b.reserve) ?? (() => { throw new Error('MOCK_RESERVE_MISSING'); })();
      writeBorrow(d, i, b.reserve, b.amount << 60n, r.liquidity.cumulativeBorrowRateBsf);
      if (input.farms !== false && r.farmDebt !== NONE) seedFarmUserState(r.farmDebt, address, owner);
    });
    now().set(address, { lamports: mockedKaminoRent(d.length), owner: KLEND, data: d });
    writeObligationTotals(now(), address);
    return address;
  }
  /** Other users' activity on a reserve (shared state FloFi does not control): a deposit at the exchange rate and/or a borrow, supply vault included. */
  function thirdParty(reserve: string, activity: { readonly deposit?: bigint; readonly borrow?: bigint }) {
    const s = now(), vault = (r: DecodedKaminoReserve, delta: bigint) => {
      const v = s.get(r.liquidity.supplyVault)!; putU64(v.data, 64, readU64(v.data, 64) + delta); if (r.liquidity.mint === WSOL) v.lamports += delta;
    };
    let r = reserveOf(s, reserve) ?? (() => { throw new Error('MOCK_RESERVE_MISSING'); })();
    if (activity.deposit) {
      const minted = activity.deposit * r.collateral.mintTotalSupply * ONE / totalSf(r), taken = (minted * totalSf(r) + (r.collateral.mintTotalSupply << 60n) - 1n) / (r.collateral.mintTotalSupply << 60n);
      writeReserve(s, reserve, { available: r.liquidity.availableAmount + taken, mintSupply: r.collateral.mintTotalSupply + minted }); vault(r, taken);
      r = reserveOf(s, reserve)!;
    }
    if (activity.borrow) {
      writeReserve(s, reserve, { available: r.liquidity.availableAmount - activity.borrow, borrowedSf: r.liquidity.borrowedAmountSf + (activity.borrow << 60n) });
      vault(r, -activity.borrow);
    }
  }
  /** Edit a reserve's bytes in place (adversarial and boundary tests). Offsets: research accountLayouts. */
  function patchReserve(address: string, edit: (data: Uint8Array, dataView: DataView) => void) { const a = now().get(address)!; edit(a.data, view(a.data)); }
  function setMarket(flags: { emergencyMode?: boolean; borrowDisabled?: boolean }) {
    const d = now().get(market)!.data;
    if (flags.emergencyMode !== undefined) d[122] = flags.emergencyMode ? 1 : 0;
    if (flags.borrowDisabled !== undefined) d[124] = flags.borrowDisabled ? 1 : 0;
  }
  return { state, rpc, profile, fundWallet, fundToken, seedUserMetadata, seedObligation, seedFarmUserState, seedFarm, patchReserve, setMarket, ata, thirdParty,
    accrue: (bps: bigint) => accrue(now(), bps), advance: (blocks: number) => { state.blockHeight += blocks; state.slot += blocks; },
    account: (address: string) => now().get(address) ?? null, setAccount: (address: string, account: MockedKaminoAccount | null) => { if (account) now().set(address, account); else now().delete(address); },
    lamports: (address: string) => now().get(address)?.lamports ?? 0n, tokenBalance: (address: string) => tokenOf(now().get(address))?.amount ?? null,
    reserve: (address: string) => reserveOf(now(), address), obligation: (address: string) => obligationOf(now(), address) };
}
export type MockedKaminoChain = ReturnType<typeof createMockedKaminoChain>;

/** PUBLIC_READ_ONLY mainnet-beta bytes (getMultipleAccounts, base64, confirmed) at slot 475,207,078, 2026-11-29T03:31:52Z, as non-zero runs [offset, base64]. */
const SNAPSHOT_ACCOUNTS: Readonly<Record<string, SnapshotAccount>> = {
  '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF': { owner: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', lamports: '495636867', size: 4664, runs: [
    [0, '9nIyYkidHHgBAAAAAAAAAPgAAAAAAAAAD7a8UIycqXItqGqIS81pueR6D7yvbpWi+5mchZzvpFIPtrxQjJypci2oaohLzWm55HoPvK9ulaL7mZyFnO+kUlVTRA=='],
    [123, 'AQAACl8CAAAAAAAAAKAlJg=='],
    [153, 'o+ERAAAAADP5UjC2ENevJ/+lo3JLMGPEy8W3mTH2+trZcKrg1bly'],
    [200, '9AEBVVwBAQCzyolv3Z5zGaJuBs35rV/uTiPySbtAZ8idW2AqzSLgbA=='],
    [272, '9AECV1wBAgAJPHowqJAFGzjnCPH8dDacrqGbi1oK3zvHneuJzQstkQ=='],
    [344, '9AEDVVwBAQDud+6fPIotW06pz9JnSfaaS/QsM8LzhNctmpGGA0iNRQ=='],
    [416, '6AMESlABAQAZARLHVI6VmBaZHsBSTsHqeVCcuVR5v9aGzNsYINtx+w=='],
    [488, '6AMFRlABAQAZARLHVI6VmBaZHsBSTsHqeVCcuVR5v9aGzNsYINtx+w=='],
    [560, '6AMGT1ABAQCzyolv3Z5zGaJuBs35rV/uTiPySbtAZ8idW2AqzSLgbA=='],
    [632, '6AMHT1ABAQAJPHowqJAFGzjnCPH8dDacrqGbi1oK3zvHneuJzQstkQ=='],
    [704, 'LAEIWl8BAQAZARLHVI6VmBaZHsBSTsHqeVCcuVR5v9aGzNsYINtx+w=='],
    [3224, '9ihcj8L1KA=='],
    [3240, '//////////9TT0wvQlRDIE1hcmtldA=='],
    [3280, '//////////8='],
    [3296, 'oIYB'],
    [3310, 'AQGZ/OajuVtF0Li3CDVjZ4vD7r/uEKff1vtz6EeujZWszgI=']] },
  'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q': { owner: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', lamports: '60913949', size: 8624, runs: [
    [0, 'K/LMyhr3O38BAAAAAAAAAKMVUxwAAAAAAT8AAKWcC2tmeujUWFWpdVBTSSyASh5w0QBYGag6K+J2mxkNDS3hEnfpbGtamjzJKMINHFtLE/NWFh0NdbeEouy5Rd68poma'],
    [128, 'BpuIV/6rgYT7aH9jRhjANdrEOdwa6ztVmKDwAAAAAAHnft1G1l+IIwc09KEaeSFYiQFIfXMGuUF4mMPPIfbAFyIq5uc5MKbFRWjEEnfkzp1z08AabXKr7r1qsWdFviXWs0ODqMY3AQAPGL268gY3lh' +
      'zkcIq0fAAAVbP3d/DyKGYEAAAAAAAAAIicC2sAAAAACQ=='],
    [296, 'W4sJLFIQshM='],
    [344, 'GzIG6PQSOnIe+zsjBw=='],
    [408, 'Bt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKk='],
    [2560, 'FgbAfyCxusbEcoZEKKrgnJIGd90B8NxUK82wJV8I1rjXbwbOZMAHAG2FVd+nPMwD/1gbgekltKVR9TagwYpgVVWXZSj9BQEf'],
    [4865, 'AQAAAAAPMkpQZADoA2MAgDoJAAAAAAAgHA=='],
    [4904, 'tHHEWnwK'],
    [4924, 'dwAAAFgbAABmAQAANCEAALkBAAAoIwAA6AEAAFQkAADTAgAAHCUAAAAHAADkJQAAVwkAABAnAAACDgAAECcAAAIOAAAQJwAAAg4AABAnAAACDgAAfQ=='],
    [5018, 'wW/yhiMAAID6ynP5HwBTT0w='],
    [5088, '6AMAAAAAAAB4AAAAAAAAAPAAAAAAAAAAKsu6x0k24lIiOvLiS41oAccMDjdaX+m0BvuaxZkTmyoDAP///////8cB////////'],
    [5417, 'gMakfo0DAFnmUb695v//awULawAAAACAUQEAAAAAAACAxqR+jQMAmtO+rkAAAAC7FAtrAAAAAIBRAQAAAAAAAgQH'],
    [5501, 'WgAA//////////8='],
    [6704, 'AdV9iykQ'],
    [6736, 'GAmYNwQ=']] },
  'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59': { owner: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', lamports: '70914159', size: 8624, runs: [
    [0, 'K/LMyhr3O38BAAAAAAAAAKMVUxwAAAAAAD8AAKWcC2tmeujUWFWpdVBTSSyASh5w0QBYGag6K+J2mxkNDS3hEv8htoceMUyW4ISLoVEX7IzvhDO1pZT/K4h5i35tN7hO'],
    [128, 'xvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWGeyO3SLWwEHINI2977pFKto7sOsqWB0t1OpIvIUi+ueZ1YunGidcfpTiv/WX+oWwGomRUfFDDqrxcpGBc+7Vy+oF0yQj4RAACRd66sq+oVaE' +
      'rXz88+CAAA9N4YAoBj/w8='],
    [264, 'iJwLawAAAAAG'],
    [296, '24f3M1i4AxU='],
    [344, '0n/AbwgI2FyhfJSp'],
    [408, 'Bt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKk='],
    [2560, 'ln+zt1hetEM3ZWvQFgO7VXnVR3C51AserkwMw6gMbdwpM6FeA3sAACELn2fj0Jd1MVl8TDgOqDhG0CpDrBcy20mSkSbCnDDv'],
    [4858, 'MgAAAAAAAAEAAAAACjJQWmQA6ANjAIA6CQAAAAAAIBw='],
    [4904, 'tHHEWnwK'],
    [4928, 'HCUAACcCAAAQJwAAMg4AABAnAAAyDgAAECcAADIOAAAQJwAAMg4AABAnAAAyDgAAECcAADIOAAAQJwAAMg4AABAnAAAyDgAAECcAADIOAABk'],
    [5017, 'gMakfo0DAADAV3OlfAIAVVNEQw=='],
    [5064, 'YgAAAAAAAABlAAAAAAAAAAIAAAAAAAAALAEAAAAAAAC0AAAAAAAAAPAAAAAAAAAAKsu6x0k24lIiOvLiS41oAccMDjdaX+m0BvuaxZkTmyoNAP///////8gB////////'],
    [5417, 'oAfC2lEAAL3v+2sIAAAAaE8LawAAAACAUQEAAAAAAACgB8LaUQAAModyjUEBAAACCQtrAAAAAIBRAQAAAAAAAQMGCA=='],
    [5504, '//////////8='],
    [5528, '//////////8='],
    [5568, '//////////8='],
    [6704, 'xx6Y3ySD'],
    [6728, 'Vlx+cAU='],
    [6768, 'eZ2iogk=']] },
  'H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S': { owner: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', lamports: '60914055', size: 8624, runs: [
    [0, 'K/LMyhr3O38BAAAAAAAAAC0UUxwAAAAAAD8AAFWcC2tmeujUWFWpdVBTSSyASh5w0QBYGag6K+J2mxkNDS3hEkeGb88PvNa0aI4i+gdjsrZOcf9eTCFaahX4KZUxAXDo'],
    [128, 'zgEOYK/tsicXvWMZL1QUWj+WWjO7gtLHAp6yzh4ggmQSW/KPXgryeL/C6tcfkA17ILWvCcifY2W+y7sV9/cUrYvsMyNpkFjjBAfhcQy3lEVQUGYC/x+ql75Fm+YZScqeRTrt8PsAAADlM50z0u7nxe' +
      'RHyxViAAAA2ZQrvMtF/A8='],
    [264, 'RZwLawAAAAAG'],
    [296, 'UNyBiQtAAhU='],
    [344, 'XvYHVx1nXguJBrYH'],
    [408, 'Bt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKk='],
    [2560, 'lqEgialRfiPBxUaRjPGCRNhpAPUyFXcI3DQVhOzdV594FMdM9wUAAKonB9Y0GgAg3Arc1G2IWO9OHh8/ORk2Tgbv7QUUYfCy'],
    [4858, 'MgAAAAAAAAEAAAAACgBQWmQA6ANjAIA6CQAAAAAAIBw='],
    [4904, 'tHHEWnwK'],
    [4924, 'AQAAABwlAAAnAgAAECcAADIOAAAQJwAAMg4AABAnAAAyDgAAECcAADIOAAAQJwAAMg4AABAnAAAyDgAAECcAADIOAAAQJwAAMg4AABAnAAAyDgAAZA=='],
    [5017, '4FfrSBsAAACAee/TFQAAVVNEVA=='],
    [5064, 'YgAAAAAAAABlAAAAAAAAAAIAAAAAAAAALAEAAAAAAAAsAQAAAAAAACwBAAAAAAAAKsu6x0k24lIiOvLiS41oAccMDjdaX+m0BvuaxZkTmyoQAP///////8kB////////'],
    [5417, 'YN77dAUAAKGCbr7u/////VcKawAAAACAUQEAAAAAAACAS5ZdBAAAexs/8/z///9e2AprAAAAAIBRAQAAAAAAAQM='],
    [5504, '/////////////////////w=='],
    [6704, '1HklUgkGAABaPcxVBA==']] },
  'FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb': { owner: 'AddressLookupTab1e1111111111111111111111111', lamports: '57851520', size: 8184, runs: [
    [0, 'AQAAAP//////////QMMRFgAAAAD3AQz1EgG1JdMcV2fT550k3pgUERa7MBbzjFXRgXsgOGiCAACYE1vdOQdQg/bBEQ+Vdl8EP+0AlhJuYHdQ7BMOlO+OM4f9soKIbRvbMroRFi/MhnVMNR6Syfsupg' +
      'i2sgWYSSQCZnro1FhVqXVQU0ksgEoecNEAWBmoOividpsZDQ0t4RKopSXAqhb4DU89GqE2Jn+ALe2UqCbdjL+b2MZc+/wkjgan1RcZLFxRIYzJTD1K8X9Y2u4Im6H9ROPb2YoAAAAABqfVFxh70WY1' +
      '2tQEVf3CwMEkxo8hVnWl27rLXwgAAAAGp9UXGMd0yShWY5hpHV62i164o5tLbVxzVVshAAAAAAbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCp'],
    [344, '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']] },
};
