// SPDX-License-Identifier: AGPL-3.0-only
// Layout fixtures only. A disposable key attests a synthetic risk test vector. Transactions have an empty
// signature slot, no valid blockhash and no proof. Simulation and lookup data are local test doubles.
import { certifiedForwardHistory, SHIPPED_MIGRATIONS } from '@defi-workflow-engine/cloud-runtime';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import {
  associatedTokenAddress, base58Encode, compileMessageV0, encodeMockedLookupTable, publicKeyBytes, serializeMessageV0,
  serializeTransaction, setComputeUnitLimit, setComputeUnitPrice, TOKEN_PROGRAM, type SolanaInstruction, type SolanaRpc,
} from '@defi-workflow-engine/reference-compiler';
import { depositReceipt, matchesDepositReceipt, validateCloakDeposit, type ManagedDeposit } from './cloak-deposit';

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
  return { review, ixs, addresses, risk, data, result, unsigned, rpc };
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
const { floFiDepositReview, floFiDepositSigningGate } = await import('../app/flofi-wallet-action');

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
  async function prepared() {
    const { review: draft, rpc, unsigned, data, result } = await fixture('SOL');
    const review = { ...draft, feeLimit: '1200000' };
    request.createSolanaRpc.mockReturnValue(rpc);
    const receipt = await floFiDepositReview(review);
    expect(receipt).toMatch(/^[a-f0-9]{64}$/);
    return { review, receipt: receipt!, rpc, unsigned, data, result };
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
    const allowed = results.filter(Boolean);
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toMatchObject({ action: 'Deposit 0.010000000 SOL', expiresAt: new Date(review.expiresAt).toISOString(),
      description: expect.stringContaining(payer + ' · Fees and rent up to 0.0012 SOL · Review ' + review.id) });
    expect(claims.size).toBe(1);
    expect(wallets).toHaveBeenCalledWith(identity.accountId);
    expect(await floFiDepositSigningGate(review, receipt, wire)).toBeNull();
    const repeated = { ...review, expiresAt: review.expiresAt + 1 };
    expect(await floFiDepositSigningGate(repeated, (await floFiDepositReview(repeated))!, wire)).toBeNull();
  });

  it('refuses a session, tenant, account, wallet, provider or origin change before simulation', async () => {
    const { review, receipt, unsigned } = await prepared();
    const run = () => floFiDepositSigningGate(review, receipt, unsigned());
    for (const session of [null, { ...identity, accountId: 'other' }, { ...identity, sessionId: 'new' }]) {
      request.currentAccountSession.mockResolvedValueOnce(session);
      expect(await run()).toBeNull();
    }
    for (const patch of [{ address: table }, { ecosystem: 'evm' }, { provider: 'turnkey' }, { origin: 'external' }]) {
      wallets.mockResolvedValueOnce([{ ...managed, ...patch }]);
      expect(await run()).toBeNull();
    }
    request.accountHost.mockResolvedValueOnce({ ...host, privy: null });
    expect(await run()).toBeNull();
    request.requestOrigin.mockResolvedValueOnce({ uri: 'https://other.example.test' });
    expect(await run()).toBeNull();
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    expect(await run()).toBeNull();
    expect(await floFiDepositReview(review)).toBeNull();
    expect(request.createSolanaRpc).not.toHaveBeenCalled();
    expect(consumeProof).not.toHaveBeenCalled();
  });

  it('rejects altered review fields, wire commitment, instruction, missing simulation and excess costs without consuming a claim', async () => {
    const { review, receipt, unsigned, data, result } = await prepared();
    const run = (candidate: ManagedDeposit = review) => floFiDepositSigningGate(candidate, receipt, unsigned());
    for (const patch of [{ asset: 'USDC' as const }, { amount: '10000001' }, { id: 'b'.repeat(32) }, { commitment: '1'.repeat(64) },
      { feeLimit: '2816560' }, { expiresAt: review.expiresAt + 1000 }]) expect(await run({ ...review, ...patch })).toBeNull();
    expect(request.createSolanaRpc).not.toHaveBeenCalled();
    for (const offset of [0, 257 + 168, 257 + 32, 257 + 72]) {
      data[offset] = data[offset]! ^ 1;
      expect(await run()).toBeNull();
      data[offset] = data[offset]! ^ 1;
    }
    request.createSolanaRpc.mockReturnValueOnce(async () => { throw Error('unavailable'); });
    expect(await run()).toBeNull();
    result.cost = 1_200_001;
    expect(await run()).toBeNull();
    expect(consumeProof).not.toHaveBeenCalled();
    result.cost = 1_200_000;
    expect(await run()).not.toBeNull();
  });

  it('keeps the claim consumed when the session is revoked during storage', async () => {
    const { review, receipt, unsigned } = await prepared();
    verifySession.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await floFiDepositSigningGate(review, receipt, unsigned())).toBeNull();
    expect(claims.size).toBe(1);
    expect(await floFiDepositSigningGate(review, receipt, unsigned())).toBeNull();
  });

  it('rechecks session, ownership, pause and expiration through the claim and fails closed on ambiguous storage responses', async () => {
    const { review, receipt, unsigned, rpc } = await prepared();
    const run = () => floFiDepositSigningGate(review, receipt, unsigned());
    verifySession.mockResolvedValueOnce(false);
    expect(await run()).toBeNull();
    wallets.mockResolvedValueOnce([managed]).mockResolvedValueOnce([{ ...managed, address: table }]);
    expect(await run()).toBeNull();
    request.createSolanaRpc.mockReturnValueOnce(async (...args: Parameters<SolanaRpc>) => {
      vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
      return rpc(...args);
    });
    expect(await run()).toBeNull();
    expect(await floFiDepositReview(review)).toBeNull();
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'false');
    const now = vi.spyOn(Date, 'now').mockReturnValue(review.expiresAt);
    expect(await run()).toBeNull();
    now.mockRestore();
    expect(consumeProof).not.toHaveBeenCalled();
    consumeProof.mockImplementationOnce(async digest => { claims.add(digest); throw Error('lost acknowledgement'); });
    expect(await run()).toBeNull();
    expect(await run()).toBeNull();
    expect(claims.size).toBe(1);
  });
});
