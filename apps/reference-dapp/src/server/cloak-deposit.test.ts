// SPDX-License-Identifier: AGPL-3.0-only
// Layout fixtures only. A disposable key attests a synthetic risk test vector. Transactions have an empty
// signature slot, no valid blockhash and no proof. Simulation and lookup data are local test doubles.
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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
  it.each(['SOL', 'USDC', 'USDT'] as const)('checks SDK pool and account layout, exact debits and simulation for %s', async asset => {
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
    for (const change of [{ asset: 'USDC' as const }, { amount: '10000001' }, { commitment: '0'.repeat(64) }])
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
