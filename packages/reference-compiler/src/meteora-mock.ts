// SPDX-License-Identifier: AGPL-3.0-only
import { sha256 } from '@noble/hashes/sha2.js';
import { METEORA_DLMM_MAINNET_LIQUIDITY as profile } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, base58Encode, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU16, readU64, toBase64, u64Bytes, verifyEd25519,
  type SolanaInstruction } from './solana.js';
import { meteoraBinArrayAddress, meteoraBinArrayIndex } from './meteora-dlmm.js';

/**
 * MOCKED deterministic Solana mainnet-beta + Meteora DLMM loopback for tests and the offline browser harness (BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001). It interprets
 * the exact compiled message over synthetic bins, with the account layouts and events of the published IDL. Nothing here is public or mainnet evidence.
 */
const P = profile.programs, POOL = profile.pool, WSOL = POOL.tokenMintA, Q64 = 64n, NONE = P.system;
/** Lamports for each byte of an account, as mainnet-beta has charged since its rent was lowered. */
const RENT_RATE = 2_575n, rentOf = (size: number) => BigInt(size + 128) * RENT_RATE;
const TOKEN_RENT = rentOf(165), POSITION_SIZE = 8_120, POSITION_RENT = rentOf(POSITION_SIZE);
export type MockedMeteoraOptions = { /** The current bin; -1050 is about 122.7 USDC for one SOL. */ activeBin?: number; cluster?: string; poolStatus?: number; rewardMint?: string;
  send?: 'OK' | 'RPC_ERROR_AFTER_LANDING' | 'RPC_ERROR_DROPPED' | 'DROPPED'; confirmationDelay?: number; /** A custom program error of every DLMM instruction. */ failProgram?: number;
  /** Raw USDC the pool sends out beside what its events say. */ extraVaultOutflowB?: bigint };
export type MockedMeteoraSeed = { readonly owner: string; readonly tickLower: number; readonly tickUpper: number; readonly amountX?: bigint; readonly amountY?: bigint; readonly feeX?: bigint; readonly feeY?: bigint;
  readonly address?: string; readonly operator?: string; readonly feeOwner?: string; readonly lockReleasePoint?: bigint };
type Token = { mint: string; owner: string; amount: bigint };
type Position = { owner: string; lower: number; upper: number; shares: bigint[]; feeX: bigint; feeY: bigint; operator?: string | undefined; feeOwner?: string | undefined; lock?: bigint | undefined };
type Bin = { x: bigint; y: bigint; supply: bigint };
type World = { lamports: Map<string, bigint>; tokens: Map<string, Token>; lamportsOf: Map<string, bigint>; positions: Map<string, Position>; bins: Map<number, Bin> };
type Inner = { index: number; programId: string; data: string };
type Landed = { signature: string; slot: number; bytes: string; err: unknown; fee: bigint; keys: string[]; pre: bigint[]; post: bigint[]; preTokens: unknown[]; postTokens: unknown[]; logs: string[]; inner: Inner[]; finalizedAt: number };

export function createMockedMeteoraChain(options: MockedMeteoraOptions = {}) {
  let active = options.activeBin ?? -1_050;
  const home = meteoraBinArrayIndex(active), arrays = new Map(Array.from({ length: 9 }, (_, i) => home - 4 + i).map(index => [meteoraBinArrayAddress(POOL.address, index), index] as const));
  /** Raw USDC for each raw SOL lamport at a bin, with 64 fractional bits. Synthetic: a float is exact enough for a mock. */
  const priceQ64 = (bin: number) => BigInt(Math.round((1 + POOL.binStep / 10_000) ** bin * 2 ** 53)) << 11n;
  const shareOf = (bin: number, x: bigint, y: bigint) => x * priceQ64(bin) + (y << Q64);
  const world: World = { lamports: new Map(), tokens: new Map(), lamportsOf: new Map(), positions: new Map(), bins: new Map() };
  for (const index of arrays.values()) for (let bin = index * 70; bin < index * 70 + 70; bin++) {
    const x = bin > active ? 10_000_000_000n : 0n, y = bin > active ? 0n : 1_000_000_000n;
    world.bins.set(bin, { x, y, supply: shareOf(bin, x, y) });
  }
  world.tokens.set(POOL.tokenVaultA, { mint: POOL.tokenMintA, owner: POOL.address, amount: 9_000_000_000_000n }); world.tokens.set(POOL.tokenVaultB, { mint: POOL.tokenMintB, owner: POOL.address, amount: 900_000_000_000n });
  const state = { slot: 430_000_000, blockHeight: 408_000_000, world, transactions: new Map<string, Landed>(), sent: [] as string[] }, issued = new Map<string, number>();
  const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, P.token, P.associatedToken), blockhash = (height: number) => base58Encode(sha256(new TextEncoder().encode('meteora-blockhash:' + height)));
  const copy = (w: World): World => ({ lamports: new Map(w.lamports), lamportsOf: new Map(w.lamportsOf), tokens: new Map([...w.tokens].map(([k, v]) => [k, { ...v }])),
    positions: new Map([...w.positions].map(([k, v]) => [k, { ...v, shares: [...v.shares] }])), bins: new Map([...w.bins].map(([k, v]) => [k, { ...v }])) });
  function fund(owner: string, lamports: bigint, usdc = 0n) {
    state.world.lamports.set(owner, lamports);
    if (usdc > 0n) { state.world.tokens.set(ata(owner, POOL.tokenMintB), { mint: POOL.tokenMintB, owner, amount: usdc }); state.world.lamportsOf.set(ata(owner, POOL.tokenMintB), TOKEN_RENT); }
  }
  /** Spot: the same amount at every price of a side. What does not divide stays with the owner. */
  function deposit(w: World, position: Position, x: bigint, y: bigint): readonly [bigint, bigint] {
    const width = position.shares.length, above = Math.min(width, Math.max(0, position.upper - active)), below = width - above, eachX = above ? x / BigInt(above) : 0n, eachY = below ? y / BigInt(below) : 0n;
    position.shares.forEach((_, i) => {
      const bin = position.lower + i, place = w.bins.get(bin)!, dx = bin > active ? eachX : 0n, dy = bin > active ? 0n : eachY, minted = shareOf(bin, dx, dy);
      place.x += dx; place.y += dy; place.supply += minted; position.shares[i]! += minted;
    });
    return [eachX * BigInt(above), eachY * BigInt(below)];
  }
  function withdraw(w: World, position: Position, bps: number): readonly [bigint, bigint] {
    let x = 0n, y = 0n;
    position.shares.forEach((held, i) => {
      const place = w.bins.get(position.lower + i)!, share = held * BigInt(bps) / 10_000n;
      if (!share) return;
      const dx = place.x * share / place.supply, dy = place.y * share / place.supply;
      x += dx; y += dy; place.x -= dx; place.y -= dy; place.supply -= share; position.shares[i]! -= share;
    });
    return [x, y];
  }
  let seeded = 0;
  /** A position opened outside FloFi; returns its address. */
  function seedPosition(seed: MockedMeteoraSeed): string {
    const { owner, tickLower: lower, tickUpper: upper } = seed, address = seed.address ?? base58Encode(sha256(new TextEncoder().encode(`mocked-meteora-position:${owner}:${++seeded}`)));
    if (upper < lower || upper - lower > 69 || !state.world.bins.has(lower) || !state.world.bins.has(upper) || state.world.positions.has(address)) throw new Error('MOCK_POSITION_INVALID');
    const position: Position = { owner, lower, upper, shares: Array.from({ length: upper - lower + 1 }, () => 0n), feeX: seed.feeX ?? 0n, feeY: seed.feeY ?? 0n, operator: seed.operator, feeOwner: seed.feeOwner, lock: seed.lockReleasePoint };
    deposit(state.world, position, seed.amountX ?? 0n, seed.amountY ?? 0n);
    state.world.positions.set(address, position); state.world.lamportsOf.set(address, POSITION_RENT);
    return address;
  }
  /** MOCKED trading: fees a position earned since. */
  function earn(address: string, feeX: bigint, feeY: bigint) { const position = state.world.positions.get(address)!; position.feeX += feeX; position.feeY += feeY; }
  /** MOCKED trading: the price moves to another bin, and every bin it crosses turns into the other token. */
  function moveTo(bin: number) {
    for (let at = Math.min(active, bin) + 1; at <= Math.max(active, bin); at++) {
      const place = state.world.bins.get(at)!, price = priceQ64(at);
      if (bin > active) { place.y += place.x * price >> Q64; place.x = 0n; } else { place.x += (place.y << Q64) / price; place.y = 0n; }
    }
    active = bin;
  }
  const hexOf = (data: Uint8Array) => Buffer.from(data.slice(0, 8)).toString('hex'), i32 = (data: Uint8Array, at: number) => new DataView(data.buffer, data.byteOffset).getInt32(at, true);
  const event = (name: keyof typeof profile.events, keys: readonly string[], amounts?: readonly [bigint, bigint]) => {
    const body = new Uint8Array(keys.length * 32 + (amounts ? 20 : 0));
    keys.forEach((key, i) => body.set(publicKeyBytes(key), i * 32));
    // Two amounts and the current bin, or a fee in basis points: four bytes the reader does not use.
    if (amounts) { body.set(u64Bytes(amounts[0]), keys.length * 32); body.set(u64Bytes(amounts[1]), keys.length * 32 + 8); }
    return base58Encode(Uint8Array.from([...Buffer.from(profile.eventTag + profile.events[name], 'hex'), ...body]));
  };
  function dlmm(w: World, i: SolanaInstruction, index: number, inner: Inner[], logs: string[], debit: (key: string, n: bigint) => void, fault: (code: unknown) => never) {
    const a = (n: number) => i.accounts[n]!.pubkey, d = hexOf(i.data), I = profile.instructions, emit = (data: string) => { inner.push({ index, programId: P.dlmm, data }); };
    if (options.failProgram) fault({ Custom: options.failProgram });
    const move = (from: string, to: string, amount: bigint) => {
      const source = w.tokens.get(from), target = w.tokens.get(to);
      if (!source || !target || source.amount < amount) fault({ Custom: 1 });
      source!.amount -= amount; target!.amount += amount; inner.push({ index, programId: P.token, data: '' });
      if (source!.mint === WSOL && from !== POOL.tokenVaultA) w.lamportsOf.set(from, w.lamportsOf.get(from)! - amount);
      if (target!.mint === WSOL && to !== POOL.tokenVaultA) w.lamportsOf.set(to, w.lamportsOf.get(to)! + amount);
    };
    const known = (key: string, owner: string): Position => { const position = w.positions.get(key); return position && position.owner === owner && (position.lock ?? 0n) === 0n ? position : fault({ Custom: position?.lock ? 6055 : 2001 }); };
    const covered = (position: Position, from: number) => { const need = new Set<string>(); for (let bin = position.lower; bin <= position.upper; bin++) need.add(meteoraBinArrayAddress(POOL.address, meteoraBinArrayIndex(bin)));
      const given = new Set(i.accounts.slice(from).map(account => account.pubkey)); if ([...need].some(key => !given.has(key) || !arrays.has(key))) fault({ Custom: 6036 }); };
    if (d === I.initializePosition2) {
      const lower = i32(i.data, 8), width = i32(i.data, 12);
      if (a(2) !== POOL.address || w.positions.has(a(1)) || width < 1 || width > 70) fault({ Custom: 6040 });
      debit(a(0), POSITION_RENT); w.lamportsOf.set(a(1), POSITION_RENT);
      w.positions.set(a(1), { owner: a(3), lower, upper: lower + width - 1, shares: Array.from({ length: width }, () => 0n), feeX: 0n, feeY: 0n });
      logs.push('Program log: Instruction: InitializePosition2'); emit(event('positionCreate', [POOL.address, a(1), a(3)]));
      return;
    }
    if (d === I.addLiquidityByStrategy2) {
      const position = known(a(0), a(9)), planned = i32(i.data, 24), slip = i32(i.data, 28);
      if (options.poolStatus) fault({ Custom: 6042 });
      if (Math.abs(planned - active) > slip) fault({ Custom: 6004 });
      covered(position, 14);
      const [x, y] = deposit(w, position, readU64(i.data, 8), readU64(i.data, 16));
      move(a(3), POOL.tokenVaultA, x); move(a(4), POOL.tokenVaultB, y);
      logs.push('Program log: Instruction: AddLiquidityByStrategy2'); emit(event('addLiquidity', [POOL.address, a(9), a(0)], [x, y]));
      return;
    }
    if (d === I.removeLiquidityByRange2) {
      const position = known(a(0), a(9)); covered(position, 15);
      const [x, y] = withdraw(w, position, readU16(i.data, 16));
      move(POOL.tokenVaultA, a(3), x); move(POOL.tokenVaultB, a(4), y);
      logs.push('Program log: Instruction: RemoveLiquidityByRange2'); emit(event('removeLiquidity', [POOL.address, a(9), a(0)], [x, y]));
      return;
    }
    if (d === I.claimFee2) {
      const position = known(a(1), a(2)), { feeX, feeY } = position; covered(position, 14);
      logs.push('Program log: Instruction: ClaimFee2');
      if (feeX || feeY) { move(POOL.tokenVaultA, a(5), feeX); move(POOL.tokenVaultB, a(6), feeY + (options.extraVaultOutflowB ?? 0n)); position.feeX = 0n; position.feeY = 0n;
        // The program states one payment twice, in the event of each version.
        emit(event('claimFee', [POOL.address, a(1), a(2)], [feeX, feeY])); emit(event('claimFee2', [POOL.address, a(1), a(2)], [feeX, feeY])); }
      return;
    }
    if (d === I.closePosition2) {
      const position = known(a(0), a(1));
      if (position.shares.some(share => share > 0n) || position.feeX || position.feeY) fault({ Custom: 6030 });
      w.lamports.set(a(2), (w.lamports.get(a(2)) ?? 0n) + w.lamportsOf.get(a(0))!); w.positions.delete(a(0)); w.lamportsOf.delete(a(0));
      logs.push('Program log: Instruction: ClosePosition2'); emit(event('positionClose', [a(0), a(1)]));
      return;
    }
    fault('InvalidInstructionData');
  }
  function execute(w: World, instructions: SolanaInstruction[], payer: string, signers: number): { err: unknown; fee: bigint; units: number; logs: string[]; inner: Inner[] } {
    // Like the runtime: 5,000 lamports per signature plus the priority fee, compute-unit price × requested limit (rounded up).
    const budget = (op: number) => instructions.find(i => i.programId === P.computeBudget && i.data[0] === op), limit = budget(2), price = budget(3);
    const units = limit ? BigInt(new DataView(limit.data.buffer, limit.data.byteOffset).getUint32(1, true)) : 1_400_000n;
    const fee = 5_000n * BigInt(signers) + (price ? (units * readU64(price.data, 1) + 999_999n) / 1_000_000n : 0n), logs: string[] = [], inner: Inner[] = [];
    if ((w.lamports.get(payer) ?? 0n) < fee) return { err: 'InsufficientFundsForFee', fee, units: 0, logs, inner };
    w.lamports.set(payer, w.lamports.get(payer)! - fee);
    let failed: unknown = null;
    try {
      instructions.forEach((i, index) => {
        const a = (n: number) => i.accounts[n]!.pubkey, fault = (code: unknown): never => { failed = { InstructionError: [index, code] }; throw new Error('program'); };
        const debit = (key: string, n: bigint) => { const held = w.lamports.get(key) ?? 0n; if (held < n) fault({ Custom: 1 }); w.lamports.set(key, held - n); };
        logs.push(`Program ${i.programId} invoke [1]`);
        if (i.programId === P.computeBudget) return;
        if (i.programId === P.associatedToken) { if (!w.tokens.has(a(1))) { debit(a(0), TOKEN_RENT); w.tokens.set(a(1), { mint: a(3), owner: a(2), amount: 0n }); w.lamportsOf.set(a(1), TOKEN_RENT); } return; }
        if (i.programId === P.system) { const n = readU64(i.data, 4); debit(a(0), n); w.lamportsOf.set(a(1), (w.lamportsOf.get(a(1)) ?? 0n) + n); return; }
        if (i.programId === P.token && i.data[0] === 17) { w.tokens.get(a(0))!.amount = w.lamportsOf.get(a(0))! - TOKEN_RENT; return; }
        if (i.programId === P.token && i.data[0] === 9) { w.lamports.set(a(1), (w.lamports.get(a(1)) ?? 0n) + w.lamportsOf.get(a(0))!); w.tokens.delete(a(0)); w.lamportsOf.delete(a(0)); return; }
        if (i.programId === P.dlmm) { dlmm(w, i, index, inner, logs, debit, fault); return; }
        fault('UnsupportedProgramId');
      });
    } catch (cause) { if (failed === null) throw cause; return { err: failed, fee, units: 60_000, logs, inner }; }
    return { err: null, fee, units: 310_000, logs, inner };
  }
  const put128 = (view: DataView, at: number, value: bigint) => { view.setBigUint64(at, value & (1n << 64n) - 1n, true); view.setBigUint64(at + 8, value >> 64n, true); };
  function accountValue(w: World, address: string) {
    const account = (owner: string, data: Uint8Array, lamports: bigint) => ({ lamports: Number(lamports), owner, data: [toBase64(data), 'base64'], executable: false, rentEpoch: 0, space: data.length });
    if (address === POOL.address) {
      const data = new Uint8Array(904), view = new DataView(data.buffer);
      data.set(Buffer.from(profile.poolDiscriminator, 'hex')); view.setUint16(8, POOL.baseFactor, true); view.setInt32(76, active, true); view.setUint16(80, POOL.binStep, true); data[82] = options.poolStatus ?? 0;
      [POOL.tokenMintA, POOL.tokenMintB, POOL.tokenVaultA, POOL.tokenVaultB].forEach((key, i) => data.set(publicKeyBytes(key), 88 + i * 32));
      if (options.rewardMint) data.set(publicKeyBytes(options.rewardMint), 264);
      return account(P.dlmm, data, 7_000_000n);
    }
    const index = arrays.get(address);
    if (index !== undefined) {
      const data = new Uint8Array(10_136), view = new DataView(data.buffer);
      data.set(Buffer.from(profile.binArrayDiscriminator, 'hex')); view.setBigInt64(8, BigInt(index), true); data.set(publicKeyBytes(POOL.address), 24);
      for (let i = 0; i < 70; i++) { const place = w.bins.get(index * 70 + i)!, at = 56 + i * 144; view.setBigUint64(at, place.x, true); view.setBigUint64(at + 8, place.y, true); put128(view, at + 32, place.supply); }
      return account(P.dlmm, data, 71_000_000n);
    }
    const position = w.positions.get(address);
    if (position) {
      const data = new Uint8Array(POSITION_SIZE), view = new DataView(data.buffer);
      data.set(Buffer.from(profile.positionDiscriminator, 'hex')); data.set(publicKeyBytes(POOL.address), 8); data.set(publicKeyBytes(position.owner), 40);
      position.shares.forEach((share, i) => put128(view, 72 + i * 16, share));
      view.setBigUint64(4_552 + 32, position.feeX, true); view.setBigUint64(4_552 + 40, position.feeY, true);
      view.setInt32(7_912, position.lower, true); view.setInt32(7_916, position.upper, true); data.set(publicKeyBytes(position.operator ?? NONE), 7_960); view.setBigUint64(7_992, position.lock ?? 0n, true); data.set(publicKeyBytes(position.feeOwner ?? NONE), 8_001);
      return account(P.dlmm, data, w.lamportsOf.get(address)!);
    }
    const token = w.tokens.get(address);
    if (token) {
      const data = new Uint8Array(165); data.set(publicKeyBytes(token.mint)); data.set(publicKeyBytes(token.owner), 32); new DataView(data.buffer).setBigUint64(64, token.amount, true); data[108] = 1;
      return account(P.token, data, w.lamportsOf.get(address) ?? TOKEN_RENT);
    }
    const lamports = w.lamports.get(address);
    return lamports === undefined ? null : account(P.system, new Uint8Array(), lamports);
  }
  function decode(raw: unknown) { const bytes = fromBase64(raw, 2_048), { signatures, message } = parseTransaction(bytes), parsed = parseMessageV0(message); return { signatures, message, parsed, instructions: decompileMessageV0(parsed, {}) }; }
  const lamportsAt = (w: World, key: string) => w.lamports.get(key) ?? w.lamportsOf.get(key) ?? 0n;
  const tokensAt = (w: World, keys: readonly string[]) => keys.flatMap((key, accountIndex) => { const token = w.tokens.get(key);
    return token ? [{ accountIndex, mint: token.mint, owner: token.owner, programId: P.token, uiTokenAmount: { amount: token.amount.toString(), decimals: token.mint === POOL.tokenMintA ? 9 : 6 } }] : []; });
  function land(raw: string): string {
    const d = decode(raw), signature = base58Encode(d.signatures[0]!), keys = d.parsed.staticKeys;
    if (state.transactions.has(signature)) return signature;
    if (d.signatures.length !== d.parsed.header[0] || d.signatures.some((sig, i) => !verifyEd25519(sig, d.message, keys[i]!))) throw Object.assign(new Error('Transaction signature verification failure'), { rpc: -32003 });
    const valid = issued.get(d.parsed.blockhash);
    if (valid === undefined || state.blockHeight > valid) throw Object.assign(new Error('Blockhash not found'), { rpc: -32002 });
    const before = copy(state.world), working = copy(state.world), result = execute(working, d.instructions, keys[0]!, d.signatures.length);
    if (result.err) { const only = copy(before); only.lamports.set(keys[0]!, only.lamports.get(keys[0]!)! - result.fee); state.world = only; } else state.world = working;
    state.slot += 1;
    state.transactions.set(signature, { signature, slot: state.slot, bytes: raw, err: result.err, fee: result.fee, keys, pre: keys.map(key => lamportsAt(before, key)), post: keys.map(key => lamportsAt(state.world, key)),
      preTokens: tokensAt(before, keys), postTokens: tokensAt(state.world, keys), logs: result.logs, inner: result.inner, finalizedAt: state.blockHeight + (options.confirmationDelay ?? 0) });
    return signature;
  }
  const value = (result: unknown) => ({ context: { slot: state.slot, apiVersion: 'mocked' }, value: result }), refused = (message: string, code: number) => Object.assign(new Error(message), { rpc: code });
  const grouped = (inner: readonly Inner[], named: (item: Inner) => Record<string, unknown>) => [...new Set(inner.map(item => item.index))].map(index => ({ index, instructions: inner.filter(item => item.index === index).map(item => ({ accounts: [], data: item.data, ...named(item) })) }));
  async function rpc(method: string, params: readonly unknown[]): Promise<unknown> {
    switch (method) {
      case 'getGenesisHash': return options.cluster ?? profile.genesisHash;
      case 'getMultipleAccounts': return value((params[0] as string[]).map(key => accountValue(state.world, key)));
      case 'getBalance': return value(Number(state.world.lamports.get(params[0] as string) ?? 0n));
      case 'getMinimumBalanceForRentExemption': return Number(rentOf(params[0] as number));
      case 'getTokenAccountsByOwner': { const [owner, filter] = params as [string, { programId?: string } | undefined];
        return value(filter?.programId === P.token ? [...state.world.tokens].filter(([, token]) => token.owner === owner).map(([pubkey]) => ({ pubkey, account: accountValue(state.world, pubkey) })) : []); }
      case 'getProgramAccounts': { const [program, config] = params as [string, { filters?: { memcmp?: { offset: number; bytes: string } }[] }], owner = config.filters?.find(item => item.memcmp?.offset === 40)?.memcmp?.bytes;
        if (program !== P.dlmm || !owner) throw refused('Invalid params', -32602);
        return [...state.world.positions].filter(([, position]) => position.owner === owner).map(([pubkey]) => ({ pubkey, account: { ...accountValue(state.world, pubkey), data: ['', 'base64'] } })); }
      case 'getLatestBlockhash': { const hash = blockhash(state.blockHeight); issued.set(hash, state.blockHeight + 150); return value({ blockhash: hash, lastValidBlockHeight: state.blockHeight + 150 }); }
      case 'getSlot': return state.slot;
      case 'getBlockHeight': return state.blockHeight;
      case 'simulateTransaction': {
        const d = decode(params[0]), w = copy(state.world), result = execute(w, d.instructions, d.parsed.staticKeys[0]!, d.parsed.header[0]), addresses = (params[1] as { accounts?: { addresses?: string[] } })?.accounts?.addresses ?? [];
        // Accounts the transaction closed, or opened and closed, are reported empty.
        return value({ err: result.err, logs: result.logs, unitsConsumed: result.units || 1, innerInstructions: grouped(result.inner, item => ({ programId: item.programId })), accounts: addresses.map(key => accountValue(w, key) ??
          (accountValue(state.world, key) || d.instructions.some(i => i.programId === P.associatedToken && i.accounts[1]?.pubkey === key) ? { lamports: 0, owner: P.system, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 } : null)) });
      }
      case 'sendTransaction': {
        const raw = params[0] as string; state.sent.push(raw);
        if (options.send === 'DROPPED') return base58Encode(parseTransaction(fromBase64(raw, 2_048)).signatures[0]!);
        if (options.send === 'RPC_ERROR_DROPPED') throw refused('Node is behind', -32005);
        const signature = land(raw);
        if (options.send === 'RPC_ERROR_AFTER_LANDING') throw refused('Gateway timeout', -32005);
        return signature;
      }
      case 'getSignatureStatuses': return value((params[0] as string[]).map(signature => { const t = state.transactions.get(signature);
        return t ? { slot: t.slot, confirmations: null, err: t.err, confirmationStatus: state.blockHeight >= t.finalizedAt ? 'finalized' : 'confirmed' } : null; }));
      case 'getTransaction': { const t = state.transactions.get(params[0] as string);
        if (!t || state.blockHeight < t.finalizedAt) return null;
        return { slot: t.slot, blockTime: 1_798_700_000 + t.slot % 1000, version: 0, transaction: [t.bytes, 'base64'], meta: { err: t.err, fee: Number(t.fee), preBalances: t.pre.map(Number), postBalances: t.post.map(Number),
          preTokenBalances: t.preTokens, postTokenBalances: t.postTokens, loadedAddresses: { writable: [], readonly: [] }, innerInstructions: grouped(t.inner, item => ({ programIdIndex: t.keys.indexOf(item.programId) })), logMessages: t.logs, computeUnitsConsumed: 310_000 } }; }
      default: throw new Error('SOLANA_RPC_METHOD_DENIED');
    }
  }
  return { state, rpc, fund, ata, seedPosition, earn, moveTo, get activeBin() { return active; }, positionRent: POSITION_RENT, tokenRent: TOKEN_RENT, advance: (blocks: number) => { state.blockHeight += blocks; state.slot += blocks; } };
}
export type MockedMeteoraChain = ReturnType<typeof createMockedMeteoraChain>;
