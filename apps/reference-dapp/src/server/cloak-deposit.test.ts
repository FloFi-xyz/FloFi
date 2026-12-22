// SPDX-License-Identifier: AGPL-3.0-only
// Layout fixtures only. A disposable key attests a synthetic risk test vector. Transactions have an empty
// signature slot, no valid blockhash and no proof. Simulation and lookup data are local test doubles.
import { certifiedForwardHistory, SHIPPED_MIGRATIONS } from '@defi-workflow-engine/cloud-runtime';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { AccountRole, address, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getAddressEncoder, getBase64EncodedWireTransaction,
  getProgramDerivedAddress, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } from '@solana/kit';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import {
  associatedTokenAddress, base58Encode, compileMessageV0, encodeMockedLookupTable, publicKeyBytes, serializeMessageV0,
  serializeTransaction, setComputeUnitLimit, setComputeUnitPrice, TOKEN_PROGRAM, type SolanaInstruction, type SolanaRpc,
} from '@defi-workflow-engine/reference-compiler';
import { depositReceipt, matchesDepositReceipt, validateCloakDeposit, type ManagedDeposit } from './cloak-deposit';
import { withinBudget } from './cloak-rpc';

const payer = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
const system = '11111111111111111111111111111111';
const table = base58Encode(new Uint8Array(32).fill(5));
const instructionsSysvar = 'Sysvar1nstructions1111111111111111111111111';
async function fixture(asset: ManagedDeposit['asset']) {
  const mint = sdk.toAddress(SOLANA_MAINNET_TOKENS[asset].mint), program = sdk.CLOAK_PROGRAM_ID;
  const amount = 10_000_000n;
  const digest = sdk.bigintToBytes32(3n), nonce = sdk.bigintToBytes32(4n);
  const review = { id: 'a'.repeat(32), wallet: payer, asset, amount: String(amount),
    commitment: Buffer.from(digest).toString('hex'), expiresAt: Date.now() + 60_000 };
  const quote = Buffer.alloc(146);
  quote[0] = 1;
  quote.set(nonce, 82);
  quote.set(digest, 114);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const risk = Buffer.concat([Buffer.from('01003000ffff1000ffff70009200ffff', 'hex'),
    publicKey.export({ type: 'spki', format: 'der' }).subarray(-32), sign(null, quote, privateKey), quote]);
  const data = Buffer.alloc(581), n0 = sdk.bigintToBytes32(1n), n1 = sdk.bigintToBytes32(2n);
  data.writeBigInt64LE(amount, 257 + 32);
  data.set(sdk.bigintToBytes32(sdk.pubkeyToFieldElement(mint)), 257 + 72);
  data.set(n0, 257 + 104);
  data.set(n1, 257 + 136);
  data.set(digest, 257 + 168);
  data.set([2, 1, 57, 3], 521);
  const { pool, treasury, merkleTree, vaultAuthority } = await sdk.getShieldPoolPDAs(program, mint);
  const [riskNonce] = await sdk.findProgramAddress(['risk_nonce', nonce], program);
  const ata = (owner: string) => associatedTokenAddress(owner, mint, TOKEN_PROGRAM, 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  const addresses = [pool, treasury, merkleTree, (await sdk.getNullifierPDA(pool, n0))[0], (await sdk.getNullifierPDA(pool, n1))[0], system,
    ...asset === 'SOL' ? [instructionsSysvar] : [vaultAuthority, ata(vaultAuthority), TOKEN_PROGRAM, instructionsSysvar, ata(payer)], riskNonce];
  const accounts = [payer, ...addresses].map((pubkey, i) => ({ pubkey, isSigner: i === 0,
    isWritable: ![system, instructionsSysvar, TOKEN_PROGRAM, vaultAuthority].includes(pubkey) }));
  const ixs: SolanaInstruction[] = [
    { programId: 'Ed25519SigVerify111111111111111111111111111', accounts: [], data: risk },
    setComputeUnitLimit(1_200_000), ...setComputeUnitPrice('100000'), { programId: program, accounts, data },
  ];
  const unsigned = () => Buffer.from(serializeTransaction(null, serializeMessageV0(compileMessageV0(payer, ixs, system, { [table]: addresses })))).toString('base64');
  /** The SDK's own creation of the pool's token account, right after the risk quote. */
  const createVault = () => {
    const associated = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
    ixs.splice(1, 0, { programId: associated, data: Uint8Array.of(0), accounts: [payer, ata(vaultAuthority), vaultAuthority, mint, system, TOKEN_PROGRAM]
      .map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })) });
  };
  const account = (owner: string, lamports: number, buf = new Uint8Array(0) as Uint8Array) =>
    ({ owner, lamports, data: [Buffer.from(buf).toString('base64'), 'base64'] });
  const result = { cost: 130_000, err: null as string | null };
  function balances(after: boolean) {
    const sol = account(system, 100_000_000 - (after ? result.cost + (asset === 'SOL' ? Number(amount) : 0) : 0));
    if (asset === 'SOL') return [sol];
    const token = Buffer.alloc(165);
    token.set(publicKeyBytes(mint));
    token.set(publicKeyBytes(payer), 32);
    token.writeBigUInt64LE(after ? 0n : amount, 64);
    return [sol, account(TOKEN_PROGRAM, 2_000_000, token)];
  }
  const rpc: SolanaRpc = async (method, params) => {
    if (method === 'getGenesisHash') return JUPITER_SOLANA_MAINNET.genesisHash;
    if (method === 'getMultipleAccounts') return { context: { slot: 1 }, value: (params[0] as string[])[0] === table ?
      [account('AddressLookupTab1e1111111111111111111111111', 42, encodeMockedLookupTable(addresses))] : balances(false) };
    if (method === 'simulateTransaction') return { value: { unitsConsumed: 10, err: result.err, accounts: balances(true) } };
    throw new Error('unexpected RPC');
  };
  return { review, ixs, addresses, risk, data, result, unsigned, rpc, createVault };
}

const LOOKUP_TABLE = 'AddressLookupTab1e1111111111111111111111111';
/** The SDK's own lookup table for `owner`, unsigned: one legacy transaction that creates it and adds four addresses. Never submitted. */
async function tableWire(owner = payer, authority = owner) {
  const programAddress = address(LOOKUP_TABLE), slot = new Uint8Array(8), key = getAddressEncoder();
  const [created, bump] = await getProgramDerivedAddress({ programAddress, seeds: [key.encode(address(authority)), slot] });
  const accounts = [{ address: created, role: AccountRole.WRITABLE }, { address: address(owner), role: AccountRole.READONLY_SIGNER },
    { address: address(owner), role: AccountRole.WRITABLE_SIGNER }, { address: address(system), role: AccountRole.READONLY }];
  const create = Uint8Array.of(0, 0, 0, 0, ...slot, bump), extend = new Uint8Array(12 + 4 * 32);
  extend[0] = 2; extend[4] = 4;
  [system, 'SysvarS1otHashes111111111111111111111111111', instructionsSysvar, 'ComputeBudget111111111111111111111111111111']
    .forEach((item, i) => extend.set(key.encode(address(item)), 12 + i * 32));
  return getBase64EncodedWireTransaction(compileTransaction(pipe(createTransactionMessage({ version: 'legacy' }), m => setTransactionMessageFeePayer(address(owner), m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: system as never, lastValidBlockHeight: 0n }, m),
    m => appendTransactionMessageInstruction({ programAddress, accounts, data: create }, m), m => appendTransactionMessageInstruction({ programAddress, accounts, data: extend }, m))));
}

describe('Managed Cloak deposits', () => {
  it.each(['SOL', 'USDC', 'USDT', 'BRS'] as const)('checks SDK pool and account layout, exact debits and simulation for %s', async asset => {
    const { review, unsigned, rpc, result, ixs } = await fixture(asset);
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(true);
    ixs.splice(2, 1); // Compact SDK transaction omits only the priority price.
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(true);
    result.cost = 2_816_561;
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(false);
    result.cost = 130_000; result.err = 'failure';
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(false);
  });
  it('refuses substituted signer, asset, amount, commitment, instructions, lookup addresses, risk quotes or notes', async () => {
    const { review, unsigned, rpc, ixs, addresses, risk, data } = await fixture('SOL');
    const wire = unsigned();
    expect(await validateCloakDeposit(wire, table, review, rpc)).toBe(false);
    for (const change of [{ asset: 'USDC' as const }, { asset: 'BRS' as const }, { amount: '10000001' }, { commitment: '0'.repeat(64) }])
      expect(await validateCloakDeposit(wire, payer, { ...review, ...change }, rpc)).toBe(false);
    ixs.unshift(setComputeUnitLimit(1));
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(false);
    ixs.shift();
    data[524] = 2;
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(false);
    data[524] = 3;
    risk[48] = risk[48]! ^ 1;
    expect(await validateCloakDeposit(unsigned(), payer, review, rpc)).toBe(false);
    addresses[0] = table;
    expect(await validateCloakDeposit(wire, payer, review, rpc)).toBe(false);
  });
  it('binds the review to its tenant, account, session, expiry, wallet and commitment', async () => {
    const { review } = await fixture('SOL');
    const env = { TENANT_ID: 'test' }, scope = ['origin', 'account', 'session'];
    const receipt = depositReceipt(review, scope, env);
    expect(matchesDepositReceipt(receipt, review, scope, env)).toBe(true);
    expect(matchesDepositReceipt(receipt, review, scope, { TENANT_ID: 'another' })).toBe(false);
    expect(matchesDepositReceipt(receipt, review, [...scope, 'another'], env)).toBe(false);
    expect(matchesDepositReceipt(receipt, { ...review, amount: '10000001' }, scope, env)).toBe(false);
    expect(() => depositReceipt(review, scope, env, review.expiresAt)).toThrow('CLOAK_REVIEW_CHANGED');
    // The deadline is the browser's clock: one minute of difference is tolerated, more is refused.
    expect(depositReceipt({ ...review, expiresAt: 1_000_000 + 179_000 }, scope, env, 1_000_000)).toMatch(/^[a-f0-9]{64}$/);
    expect(() => depositReceipt({ ...review, expiresAt: 1_000_000 + 181_000 }, scope, env, 1_000_000)).toThrow('CLOAK_REVIEW_CHANGED');
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the counted lookup table is part of what the receipt binds, and only a token's Review may count it.
  it('binds whether the Review counted the lookup table, never for SOL, and keeps the receipts issued before that field existed', () => {
    const scope = ['origin', 'account', 'session'], env = { TENANT_ID: 'test', FLOFI_SESSION_SECRET: 'f'.repeat(32) };
    const review: ManagedDeposit = { id: 'a'.repeat(32), wallet: payer, asset: 'USDC', amount: '10000000', commitment: '3'.padStart(64, '0'), expiresAt: 1_060_000, feeLimit: '1200000' };
    const issue = (patch: object = {}) => depositReceipt({ ...review, ...patch }, scope, env, 1_000_000);
    // The receipt of this Review as the revision before this field issued it (c75924c).
    expect(issue()).toBe('8326bae2731a6a3240e19e27fe5a8926571df4399745e8d7c190eb8adad6e050');
    expect(issue({ setup: true })).not.toBe(issue());
    for (const setup of [false, null, 1, 'true']) expect(() => issue({ setup })).toThrow('CLOAK_REVIEW_CHANGED');
    expect(() => issue({ setup: true, asset: 'SOL' })).toThrow('CLOAK_REVIEW_CHANGED');
  });
});

// Exercise the actual server actions, receipt, wire policy and claim key. Substitute the host, external RPC
// and unrelated flow actions only. consumeProof models the store's atomic unique insert.
const request = vi.hoisted(() => ({
  accountHost: vi.fn(), currentAccountSession: vi.fn(), requestOrigin: vi.fn(), createSolanaRpc: vi.fn(),
}));
vi.mock('./conversation-scope', () => ({ currentConversationScope: async () => 's'.repeat(32) }));
const ledger = vi.hoisted(() => vi.fn());
vi.mock('./platform-state-host', () => ({ platformStateHost: async () => ({ db: { query: ledger } }) }));
vi.mock('../accounts/account-host', () => ({ accountHost: request.accountHost, currentAccountSession: request.currentAccountSession }));
vi.mock('./session-principal', () => ({ requestOrigin: request.requestOrigin }));
vi.mock('./solana-rpc', () => ({ createSolanaRpc: request.createSolanaRpc, solanaRpcOverride: () => undefined }));
vi.mock('../app/jupiter-action', () => ({ jupiterStatus: vi.fn() }));
vi.mock('../app/solana-transfer-action', () => ({ solanaTransferStatus: vi.fn() }));
vi.mock('../app/robinhood-transfer-action', () => ({ transferStatus: vi.fn() }));
vi.mock('../app/public-testnet-action', () => ({ publicStatus: vi.fn() }));
const { floFiDepositReview, floFiDepositSetupGate, floFiDepositSigningGate, floFiWalletInfo } = await import('../app/flofi-wallet-action');
/** The gate's own fixed code, or OK (BUILD-FLOFI-WALLET-PARITY-MASTER-001, P07: a refusal says why). */
const codeOf = async (gate: ReturnType<typeof floFiDepositSigningGate>) => { const result = await gate; return result.ok ? 'OK' : result.code; };

describe('FloFi Wallet single-use Cloak deposit authorization', () => {
  const identity = { accountId: 'owner', sessionId: 'session' };
  const managed = { ecosystem: 'solana', address: payer, origin: 'generated', provider: 'privy' };
  const origin = 'https://staging.example.test';
  const claims = new Set<string>();
  const consumeProof = vi.fn(async (digest: string) => {
    if (claims.has(digest)) return false;
    claims.add(digest);
    return true;
  });
  const wallets = vi.fn(), verifySession = vi.fn();
  const host = { privy: {}, store: { wallets, verifySession, consumeProof } };
  beforeEach(() => {
    claims.clear();
    vi.clearAllMocks();
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'a'.repeat(40));
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    vi.stubEnv('FLOFI_PUBLIC_ORIGIN', origin);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'false');
    request.accountHost.mockResolvedValue(host);
    request.currentAccountSession.mockResolvedValue(identity);
    request.requestOrigin.mockResolvedValue({ uri: origin });
    wallets.mockResolvedValue([managed]);
    verifySession.mockResolvedValue(true);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  async function prepared(asset: ManagedDeposit['asset'] = 'SOL', patch: Partial<ManagedDeposit> = {}) {
    const { review: draft, rpc, unsigned, data, result, createVault } = await fixture(asset);
    const review: ManagedDeposit = { ...draft, feeLimit: '1200000', ...patch };
    request.createSolanaRpc.mockReturnValue(rpc);
    const receipt = await floFiDepositReview(review);
    expect(receipt).toMatch(/^[a-f0-9]{64}$/);
    return { review, receipt: receipt!, rpc, unsigned, data, result, createVault };
  }

  it('requires canonical production, a matching build, schema 46 and an unpaused review', async () => {
    const { review } = await prepared();
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    vi.stubEnv('FLOFI_PUBLIC_ORIGIN', 'https://flofi.xyz');
    vi.stubEnv('FLOFI_CLOAK_PRODUCTION', 'enabled');
    // The gate checks the whole certified history (BUILD-FLOFI-PRODUCT-FIX-009, P05): its real rows up to a version, and the private store's own table.
    const history = [...SHIPPED_MIGRATIONS, ...certifiedForwardHistory(true)];
    const schema = (upTo: number) => async (sql: string) => ({ rows: sql.includes('to_regclass') ? [{ present: true }] : history.slice(0, upTo) });
    ledger.mockImplementation(schema(46));
    expect(await floFiDepositReview(review)).toBeNull();
    request.requestOrigin.mockResolvedValue({ uri: 'https://flofi.xyz' });
    ledger.mockImplementationOnce(schema(45));
    expect(await floFiDepositReview(review)).toBeNull();
    expect(await floFiDepositReview(review)).toBeTruthy();
    ledger.mockImplementation(schema(47));
    expect(await floFiDepositReview(review)).toBeTruthy();
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'b'.repeat(40));
    expect(await floFiDepositReview(review)).toBeNull();
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'a'.repeat(40));
    vi.stubEnv('FLOFI_CLOAK_PAUSED', 'true');
    expect(await floFiDepositReview(review)).toBeNull();
  });

  it('only one concurrent request wins, and a new receipt for the same operation cannot replay the claim', async () => {
    const { review, receipt, unsigned } = await prepared();
    const wire = unsigned();
    const results = await Promise.all(Array.from({ length: 3 }, () => floFiDepositSigningGate(review, receipt, wire)));
    const allowed = results.filter(result => result.ok);
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toMatchObject({ value: { action: 'Deposit 0.010000000 SOL', expiresAt: new Date(review.expiresAt).toISOString(),
      description: expect.stringContaining(payer + ' · Fees and rent up to 0.0012 SOL · Review ' + review.id) } });
    expect(results.filter(result => !result.ok)).toEqual(Array(2).fill({ ok: false, code: 'CLOAK_OPERATION_DUPLICATE' }));
    expect(claims.size).toBe(1);
    expect(wallets).toHaveBeenCalledWith(identity.accountId);
    expect(await codeOf(floFiDepositSigningGate(review, receipt, wire))).toBe('CLOAK_OPERATION_DUPLICATE');
    const repeated = { ...review, expiresAt: review.expiresAt + 1 };
    expect(await codeOf(floFiDepositSigningGate(repeated, (await floFiDepositReview(repeated))!, wire))).toBe('CLOAK_OPERATION_DUPLICATE');
  });

  it('refuses a session, tenant, account, wallet, provider or origin change before simulation', async () => {
    const { review, receipt, unsigned } = await prepared();
    const run = () => codeOf(floFiDepositSigningGate(review, receipt, unsigned()));
    for (const [session, code] of [[null, 'FLOFI_WALLET_ACCOUNT_REQUIRED'], [{ ...identity, accountId: 'other' }, 'CLOAK_REVIEW_CHANGED'],
      [{ ...identity, sessionId: 'new' }, 'CLOAK_REVIEW_CHANGED']] as const) {
      request.currentAccountSession.mockResolvedValueOnce(session);
      expect(await run()).toBe(code);
    }
    for (const patch of [{ address: table }, { ecosystem: 'evm' }, { provider: 'turnkey' }, { origin: 'external' }]) {
      wallets.mockResolvedValueOnce([{ ...managed, ...patch }]);
      expect(await run()).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    }
    request.accountHost.mockResolvedValueOnce({ ...host, privy: null });
    expect(await run()).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    request.requestOrigin.mockResolvedValueOnce({ uri: 'https://other.example.test' });
    expect(await run()).toBe('CLOAK_UNAVAILABLE');
    // A pause says it is a pause, and an account over its budget says so: neither is a deposit that failed validation.
    vi.stubEnv('FLOFI_CLOAK_PAUSED', 'true');
    expect(await run()).toBe('EXECUTION_PAUSED');
    vi.stubEnv('FLOFI_CLOAK_PAUSED', 'false');
    request.currentAccountSession.mockResolvedValue({ ...identity, accountId: 'busy' });
    while (withinBudget('managed-deposit/busy'));
    expect(await run()).toBe('FLOFI_WALLET_RATE_LIMITED');
    request.currentAccountSession.mockResolvedValue(identity);
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    expect(await run()).toBe('CLOAK_UNAVAILABLE');
    expect(await floFiDepositReview(review)).toBeNull();
    expect(request.createSolanaRpc).not.toHaveBeenCalled();
    expect(consumeProof).not.toHaveBeenCalled();
  });

  it('rejects altered review fields, wire commitment, instruction, missing simulation and excess costs without consuming a claim', async () => {
    const { review, receipt, unsigned, data, result } = await prepared();
    const run = (candidate: ManagedDeposit = review) => codeOf(floFiDepositSigningGate(candidate, receipt, unsigned()));
    for (const patch of [{ asset: 'USDC' as const }, { amount: '10000001' }, { id: 'b'.repeat(32) }, { commitment: '1'.repeat(64) },
      { feeLimit: '2816560' }, { expiresAt: review.expiresAt + 1000 }]) expect(await run({ ...review, ...patch })).toBe('CLOAK_REVIEW_CHANGED');
    expect(request.createSolanaRpc).not.toHaveBeenCalled();
    for (const offset of [0, 257 + 168, 257 + 32, 257 + 72]) {
      data[offset] = data[offset]! ^ 1;
      expect(await run()).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
      data[offset] = data[offset]! ^ 1;
    }
    // What stopped the check reaches the person: Solana could not be read, or the simulation failed. A provider's own words never do.
    for (const [message, code] of [['SOLANA_RPC_UNAVAILABLE', 'CLOAK_RPC_UNAVAILABLE'], ['fetch failed', 'CLOAK_RPC_UNAVAILABLE'], ['unavailable: key=abc', 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED']] as const) {
      request.createSolanaRpc.mockReturnValueOnce(async () => { throw Error(message); });
      expect(await run()).toBe(code);
    }
    result.err = 'failure';
    expect(await run()).toBe('CLOAK_SIMULATION_FAILED');
    result.err = null;
    result.cost = 1_200_001;
    expect(await run()).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    expect(consumeProof).not.toHaveBeenCalled();
    result.cost = 1_200_000;
    expect(await run()).toBe('OK');
  });

  it('keeps the claim consumed when the session is revoked during storage', async () => {
    const { review, receipt, unsigned } = await prepared();
    verifySession.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await codeOf(floFiDepositSigningGate(review, receipt, unsigned()))).toBe('CLOAK_SESSION_CHANGED');
    expect(claims.size).toBe(1);
    expect(await codeOf(floFiDepositSigningGate(review, receipt, unsigned()))).toBe('CLOAK_OPERATION_DUPLICATE');
  });

  it('rechecks session, ownership, pause and expiration through the claim and fails closed on ambiguous storage responses', async () => {
    const { review, receipt, unsigned, rpc } = await prepared();
    const run = () => codeOf(floFiDepositSigningGate(review, receipt, unsigned()));
    verifySession.mockResolvedValueOnce(false);
    expect(await run()).toBe('CLOAK_SESSION_CHANGED');
    wallets.mockResolvedValueOnce([managed]).mockResolvedValueOnce([{ ...managed, address: table }]);
    expect(await run()).toBe('CLOAK_SESSION_CHANGED');
    request.createSolanaRpc.mockReturnValueOnce(async (...args: Parameters<SolanaRpc>) => {
      vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
      return rpc(...args);
    });
    expect(await run()).toBe('EXECUTION_PAUSED');
    expect(await floFiDepositReview(review)).toBeNull();
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'false');
    // Expired before the check (the receipt no longer matches), and while the simulation ran.
    const now = vi.spyOn(Date, 'now').mockReturnValue(review.expiresAt);
    expect(await run()).toBe('CLOAK_REVIEW_CHANGED');
    now.mockRestore();
    let late: { mockRestore(): void } | undefined;
    request.createSolanaRpc.mockReturnValueOnce(async (...args: Parameters<SolanaRpc>) => {
      late ??= vi.spyOn(Date, 'now').mockReturnValue(review.expiresAt);
      return rpc(...args);
    });
    expect(await run()).toBe('CLOAK_REVIEW_EXPIRED');
    late?.mockRestore();
    expect(consumeProof).not.toHaveBeenCalled();
    consumeProof.mockImplementationOnce(async digest => { claims.add(digest); throw Error('lost acknowledgement'); });
    expect(await run()).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    expect(await run()).toBe('CLOAK_OPERATION_DUPLICATE');
    expect(claims.size).toBe(1);
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the lookup table a token deposit needs when Cloak's relay cannot supply it, in its own gate.
  it('signs the counted lookup table once, beside the deposit\'s own claim, and says what it costs', async () => {
    const { review, receipt, unsigned } = await prepared('USDC', { setup: true });
    const wire = await tableWire();
    const results = await Promise.all(Array.from({ length: 3 }, () => floFiDepositSetupGate(review, receipt, wire)));
    expect(results.filter(result => result.ok)).toEqual([{ ok: true, value: { title: 'FloFi reviewed deposit', action: 'Prepare an address table',
      description: 'Solana Mainnet (real funds) · Setup for your deposit of 10.000000 USDC · ' + payer + ' · Rent and fee up to 0.00574004 SOL · Review ' + review.id,
      expiresAt: new Date(review.expiresAt).toISOString() } }]);
    expect(results.filter(result => !result.ok)).toEqual(Array(2).fill({ ok: false, code: 'CLOAK_OPERATION_DUPLICATE' }));
    expect(claims.size).toBe(1);
    // The deposit it serves keeps its own single claim and its own ceiling.
    const deposit = await floFiDepositSigningGate(review, receipt, unsigned());
    expect(deposit).toMatchObject({ ok: true, value: { action: 'Deposit 10.000000 USDC', description: expect.stringContaining(' · Fees and rent up to 0.0012 SOL · ') } });
    expect(claims.size).toBe(2);
    expect(await codeOf(floFiDepositSetupGate(review, receipt, wire))).toBe('CLOAK_OPERATION_DUPLICATE');
    // A new receipt for the same Review cannot replay it.
    const repeated = { ...review, expiresAt: review.expiresAt + 1 };
    expect(await codeOf(floFiDepositSetupGate(repeated, (await floFiDepositReview(repeated))!, wire))).toBe('CLOAK_OPERATION_DUPLICATE');
  });

  it('never signs a lookup table for SOL, for a Review that did not count it, or any other bytes, and consumes no claim', async () => {
    const sol = await prepared(), plain = await prepared('USDC'), { review, receipt, unsigned } = await prepared('USDC', { setup: true });
    const wire = await tableWire();
    expect(await floFiDepositReview({ ...sol.review, setup: true })).toBeNull();
    expect(await codeOf(floFiDepositSetupGate({ ...sol.review, setup: true }, sol.receipt, wire))).toBe('CLOAK_LOOKUP_TABLE_REQUIRED');
    expect(await codeOf(floFiDepositSetupGate(plain.review, plain.receipt, wire))).toBe('CLOAK_LOOKUP_TABLE_REQUIRED');
    // Saying it was counted needs the receipt of a Review that counted it.
    expect(await codeOf(floFiDepositSetupGate({ ...plain.review, setup: true }, plain.receipt, wire))).toBe('CLOAK_REVIEW_CHANGED');
    // The deposit itself, another wallet's table, a table another key owns, and a table that already carries a signature.
    const signed = Buffer.from(wire, 'base64');
    signed[1] = 1;
    for (const other of [unsigned(), await tableWire(table), await tableWire(payer, table), signed.toString('base64'), 'AA=='])
      expect(await codeOf(floFiDepositSetupGate(review, receipt, other))).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    // And the table is never a deposit.
    expect(await codeOf(floFiDepositSigningGate(review, receipt, wire))).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    expect(consumeProof).not.toHaveBeenCalled();
  });

  it('rechecks session, ownership, pause and deadline for the lookup table as for the deposit', async () => {
    const { review, receipt, rpc } = await prepared('USDC', { setup: true });
    const wire = await tableWire(), run = () => codeOf(floFiDepositSetupGate(review, receipt, wire));
    request.currentAccountSession.mockResolvedValueOnce({ ...identity, sessionId: 'new' });
    expect(await run()).toBe('CLOAK_REVIEW_CHANGED');
    wallets.mockResolvedValueOnce([{ ...managed, provider: 'turnkey' }]);
    expect(await run()).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    verifySession.mockResolvedValueOnce(false);
    expect(await run()).toBe('CLOAK_SESSION_CHANGED');
    request.createSolanaRpc.mockReturnValueOnce(async () => 'another-cluster');
    expect(await run()).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    request.createSolanaRpc.mockReturnValueOnce(async (...args: Parameters<SolanaRpc>) => { vi.stubEnv('FLOFI_CLOAK_PAUSED', 'true'); return rpc(...args); });
    expect(await run()).toBe('EXECUTION_PAUSED');
    vi.stubEnv('FLOFI_CLOAK_PAUSED', 'false');
    let late: { mockRestore(): void } | undefined;
    request.createSolanaRpc.mockReturnValueOnce(async (...args: Parameters<SolanaRpc>) => { late ??= vi.spyOn(Date, 'now').mockReturnValue(review.expiresAt); return rpc(...args); });
    expect(await run()).toBe('CLOAK_REVIEW_EXPIRED');
    late?.mockRestore();
    expect(consumeProof).not.toHaveBeenCalled();
    verifySession.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await run()).toBe('CLOAK_SESSION_CHANGED');
    expect(claims.size).toBe(1);
  });

  it('lets a deposit create the pool\'s token account only when the Review counted its rent, and states the higher ceiling', async () => {
    const plain = await prepared('USDC');
    plain.createVault();
    expect(await codeOf(floFiDepositSigningGate(plain.review, plain.receipt, plain.unsigned()))).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    const { review, receipt, unsigned, result, createVault } = await prepared('USDC', { setup: true });
    // Without the creation the ceiling stays the deposit's own.
    result.cost = 1_200_001;
    expect(await codeOf(floFiDepositSigningGate(review, receipt, unsigned()))).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    createVault();
    result.cost = 1_200_000 + 2_039_281;
    expect(await codeOf(floFiDepositSigningGate(review, receipt, unsigned()))).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    expect(consumeProof).not.toHaveBeenCalled();
    result.cost = 1_200_000 + 2_039_280;
    expect(await floFiDepositSigningGate(review, receipt, unsigned()))
      .toMatchObject({ ok: true, value: { description: expect.stringContaining(' · Fees and rent up to 0.00323928 SOL · ') } });
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): "signed out" retires the page's FloFi wallets and locks the private account, so only a real one is said.
  it('tells an account that could not be read from a signed-out one', async () => {
    const signedIn = { ok: true, value: { walletOrigin: null, wallets: [{ ecosystem: 'solana', address: payer, label: 'Wallet' }] } };
    wallets.mockResolvedValue([{ ...managed, label: 'Wallet' }]);
    expect(await floFiWalletInfo()).toEqual(signedIn);
    request.accountHost.mockRejectedValueOnce(Error('connection terminated'));
    expect(await floFiWalletInfo()).toEqual({ ok: false, code: 'FLOFI_WALLET_UNAVAILABLE' });
    // As the account host answers a session record it could not read: null, or the error for a caller that asks to be told.
    request.currentAccountSession.mockImplementation(async (_host: unknown, _env: unknown, unread?: string) => { if (unread === 'throw') throw Error('connection terminated'); return null; });
    expect(await floFiWalletInfo()).toEqual({ ok: false, code: 'FLOFI_WALLET_UNAVAILABLE' });
    // Signed out or revoked, and a deployment without accounts.
    request.currentAccountSession.mockResolvedValue(null);
    expect(await floFiWalletInfo()).toEqual({ ok: true, value: null });
    request.currentAccountSession.mockResolvedValue(identity);
    request.accountHost.mockResolvedValueOnce(null);
    expect(await floFiWalletInfo()).toEqual({ ok: true, value: null });
  });
});
