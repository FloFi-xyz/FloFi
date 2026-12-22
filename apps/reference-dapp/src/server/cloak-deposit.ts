// SPDX-License-Identifier: AGPL-3.0-only
// Pinned to @cloak.dev/sdk 0.2.26 buildTransactInstruction + submitTransactionDirect.
// No SDK or private account data on the server. An SDK change must pass a new layout review.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import {
  associatedTokenAddress, base58Encode, decompileMessageV0, findProgramAddress, fromBase64, isStrictSolanaSigner,
  parseMessageV0, parseTransaction, publicKeyBytes, readSolanaAccounts, readU64, setComputeUnitLimit, setComputeUnitPrice,
  simulateSolanaMessage, solanaTokenAmount, TOKEN_PROGRAM, verifyEd25519, verifyLookupTables, verifySolanaCluster,
  type SolanaInstruction, type SolanaRpc,
} from '@defi-workflow-engine/reference-compiler';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { walletSessionKey } from './wallet-session.ts';
import { deploymentTenant } from './deployment.ts';

const PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW';
const SYSVAR = 'Sysvar1nstructions1111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const ED25519 = 'Ed25519SigVerify111111111111111111111111111';
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
// BRS (BUILD-FLOFI-SOLANA-PRIVACY-001): a classic SPL Token mint, so its deposit has the same pinned SPL layout as USDC and USDT.
const assets = ['SOL', 'USDC', 'USDT', 'BRS'] as const;
const scalar = (bytes: Uint8Array) => BigInt('0x' + Buffer.from(bytes).toString('hex'));
const pda = (name: string, ...seeds: Uint8Array[]) => findProgramAddress([Buffer.from(name), ...seeds], PROGRAM);
const ata = (owner: string, mint: string) => associatedTokenAddress(owner, mint, TOKEN_PROGRAM, ATA);
const minimum = (asset: ManagedDeposit['asset']) => asset === 'SOL' ? 10_000_000n : 1_000_000n;
export type ManagedDeposit = {
  id: string; wallet: string; asset: typeof assets[number]; amount: string; commitment: string; expiresAt: number; feeLimit?: string;
  /** BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): this Review counted what a token deposit costs when Cloak's relay cannot supply its lookup table: the SDK's own
   * table (`LOOKUP_TABLE_COST`) and the pool's token account (`VAULT_RENT`). `feeLimit` stays the ceiling of the deposit transaction alone. */
  setup?: true;
};
type Env = Readonly<Record<string, string | undefined>>;
/** The browser sets a Review's deadline with its own clock (two minutes ahead). The server accepts a deadline up to one more minute away,
 * so an ordinary clock difference does not refuse every Review; an expired deadline is always refused by the server's clock. */
export const REVIEW_WINDOW_MS = 180_000;

// A cheaper rent quote at Review must also lower the maximum debit permitted by simulation.
const MAX_FEES = 2_816_560n;
/** The rent of the pool's token account, which a token's first deposit creates. */
export const VAULT_RENT = 2_039_280n;
/** The most the SDK's own lookup table costs: the rent of its 56-byte header and 20 addresses, and the fee of its one signature. */
export const LOOKUP_TABLE_COST = 5_735_040n + 5_000n;
export function depositFeeLimit({ feeLimit }: ManagedDeposit) {
  if (feeLimit === undefined) return MAX_FEES;
  if (typeof feeLimit !== 'string' || !/^[1-9]\d{0,7}$/.test(feeLimit)) throw new Error('CLOAK_REVIEW_CHANGED');
  return BigInt(feeLimit) < MAX_FEES ? BigInt(feeLimit) : MAX_FEES;
}

// A server review issued before the person clicks Authorize. The wallet session, tenant and origin are bound
// without writing an account identifier or the wire transaction into the browser's review receipt.
export function depositReceipt(review: ManagedDeposit, scope: readonly string[], env: Env, now = Date.now()): string {
  const { id, wallet, asset, amount, commitment, expiresAt, setup } = review;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || !isStrictSolanaSigner(wallet) || !assets.includes(asset)
    || typeof amount !== 'string' || !/^[1-9]\d{0,18}$/.test(amount) || BigInt(amount) < minimum(asset) || BigInt(amount) >= 1n << 63n
    || typeof commitment !== 'string' || !/^[0-9a-f]{64}$/.test(commitment) || !BigInt('0x' + commitment) || BigInt('0x' + commitment) >= FIELD
    || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + REVIEW_WINDOW_MS
    || setup !== undefined && (setup !== true || asset === 'SOL'))
    throw new Error('CLOAK_REVIEW_CHANGED');
  const key = Buffer.from(hkdfSync('sha256', walletSessionKey(env), 'flofi', 'flofi/cloak-deposit/v1', 32));
  // Appended only when it was counted, so a receipt issued before this field existed stays valid.
  return createHmac('sha256', key).update(JSON.stringify([deploymentTenant(env), ...scope, PROGRAM, id, wallet, asset, amount, commitment, expiresAt, String(depositFeeLimit(review)),
    ...setup ? ['setup'] : []])).digest('hex');
}
export function matchesDepositReceipt(receipt: unknown, review: ManagedDeposit, scope: readonly string[], env: Env): boolean {
  return typeof receipt === 'string' && /^[a-f0-9]{64}$/.test(receipt) &&
    timingSafeEqual(Buffer.from(receipt), Buffer.from(depositReceipt(review, scope, env)));
}

/** Whether a deposit `validateCloakDeposit` accepted also creates the pool's token account, so its ceiling includes `VAULT_RENT`. */
export function createsVault(base64: string): boolean {
  const { staticKeys, instructions } = parseMessageV0(parseTransaction(fromBase64(base64, 1644)).message);
  return staticKeys[instructions[1]!.programIdIndex] === ATA;
}

const isBudget = (actual: SolanaInstruction, expected: SolanaInstruction) =>
  actual.programId === expected.programId && !actual.accounts.length && Buffer.from(actual.data).equals(expected.data);
function matchesAccounts(ix: SolanaInstruction, keys: string[], readonly: string[]) {
  return ix.accounts.length === keys.length && ix.accounts.every(({ pubkey, isSigner, isWritable }, i) =>
    pubkey === keys[i] && isSigner === (i === 0) && isWritable === !readonly.includes(pubkey));
}

/** The RPC also uses this policy for owner-signed deposits. A pre-sign review additionally requires a successful
 * simulation on the configured mainnet RPC, the recipient commitment and the exact wallet debits. */
export async function validateCloakDeposit(base64: string, payer: string, review?: ManagedDeposit, rpc?: SolanaRpc, external = false,
  failure?: (code: 'CLOAK_SIMULATION_FAILED' | 'CLOAK_RPC_UNAVAILABLE') => void): Promise<boolean> {
  try {
    const bytes = fromBase64(base64, 1644);
    if (bytes.length > 1232 || bytes[0] !== 1) return false;
    const tx = parseTransaction(bytes), message = parseMessageV0(tx.message);
    if (message.header[0] !== 1 || message.staticKeys[0] !== payer || message.instructions.length < 3 || message.instructions.length > 5
      || message.lookups.length > 4 || (review && (review.wallet !== payer || tx.signatures[0]!.some(Boolean)))) return false;
    // Program indices must be static and read-only. Exclude unused addresses and extra accounts.
    const used = new Set(message.instructions.flatMap(ix => [ix.programIdIndex, ...ix.accounts]));
    if (used.size !== message.staticKeys.length + message.lookups.reduce((n, l) => n + l.readonly.length + l.writable.length, 0)
      || message.instructions.some(ix => ix.programIdIndex < message.staticKeys.length - message.header[2])) return false;
    const client = rpc ?? createSolanaRpc(solanaRpcOverride(process.env.GRYLOO_SOLANA_RPC_URL, 'CLOAK_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc, false);
    await verifySolanaCluster(client, JUPITER_SOLANA_MAINNET.genesisHash);
    const tables = await verifyLookupTables(client, message.lookups.map(lookup => lookup.table));
    const instructions = decompileMessageV0(message, tables);
    const risk = instructions.shift()!, deposit = instructions.pop()!;
    // One self-contained Ed25519 verification, including the 146-byte deposit quote. No references into other instructions.
    const quote = risk.data.subarray(112), signer = base58Encode(risk.data.subarray(16, 48));
    if (risk.programId !== ED25519 || risk.accounts.length || quote.length !== 146 || quote[0] !== 1
      || Buffer.from(risk.data.subarray(0, 16)).toString('hex') !== '01003000ffff1000ffff70009200ffff'
      || !isStrictSolanaSigner(signer) || !verifyEd25519(risk.data.subarray(48, 112), quote, signer)) return false;
    // Discriminator, 256 proof bytes, 264 public inputs, then exactly one recoverable 57-byte v3 note.
    const data = deposit.data, inputs = data.subarray(257, 521);
    if (deposit.programId !== PROGRAM || data.length !== 581 || data[0] !== 0 || data[521] !== 2 ||
      data[522] !== 1 || data[523] !== 57 || data[524] !== 3) return false;
    const amount = readU64(inputs, 32), mintField = scalar(inputs.subarray(72, 104));
    const asset = assets.find(symbol => scalar(publicKeyBytes(SOLANA_MAINNET_TOKENS[symbol].mint)) % FIELD === mintField);
    if (!asset || amount < minimum(asset) || amount >= 1n << 63n || (review && (review.asset !== asset || review.amount !== String(amount)
      || review.commitment !== Buffer.from(inputs.subarray(168, 200)).toString('hex')))) return false;
    const mint = SOLANA_MAINNET_TOKENS[asset].mint, seed = publicKeyBytes(mint), pool = pda('pool', seed);
    const nonce = pda('risk_nonce', quote.subarray(82, 114));
    const keys = [payer, pool, pda('treasury', seed), pda('merkle_tree', seed), pda('nullifier', publicKeyBytes(pool), inputs.subarray(104, 136)),
      pda('nullifier', publicKeyBytes(pool), inputs.subarray(136, 168)), SYSTEM];
    const readonly = [SYSTEM, SYSVAR, TOKEN_PROGRAM];
    const balances = [payer];
    let vaultRent = 0n;
    if (asset === 'SOL') keys.push(SYSVAR, nonce);
    else {
      const authority = pda('vault_authority', seed), vault = ata(authority, mint), source = ata(payer, mint);
      keys.push(authority, vault, TOKEN_PROGRAM, SYSVAR, source, nonce);
      readonly.push(authority);
      balances.push(source);
      if (instructions[0]?.programId === ATA) {
        const create = instructions.shift()!;
        if ((review && !external) || create.data.length !== 1 || create.data[0] !== 0 ||
          !matchesAccounts(create, [payer, vault, authority, mint, SYSTEM, TOKEN_PROGRAM], [...readonly, mint])) return false;
        vaultRent = VAULT_RENT;
      }
    }
    if (!matchesAccounts(deposit, keys, readonly) || !isBudget(instructions.shift()!, setComputeUnitLimit(1_200_000))
      || instructions.length > 1 || (instructions.length && !isBudget(instructions[0]!, setComputeUnitPrice('100000')[0]!))) return false;
    if (!review) return true;
    // The pinned program checks the configured risk signer, quote binding and proof. Refuse even a successful
    // simulation that does not debit exactly the reviewed asset or exceeds the wallet cost budget.
    const before = (await readSolanaAccounts(client, balances)).accounts;
    const after = (await simulateSolanaMessage(client, tx.message, balances, 'CLOAK')).accounts;
    if (before[0]?.owner !== SYSTEM || after[0]?.owner !== SYSTEM) return false;
    const cost = before[0].lamports - after[0].lamports - (asset === 'SOL' ? amount : 0n);
    if (cost < 0n || cost > depositFeeLimit(review) + vaultRent) return false;
    if (asset !== 'SOL') {
      const start = solanaTokenAmount(before[1]!, payer, mint), end = solanaTokenAmount(after[1]!, payer, mint);
      if (start === null || end === null || BigInt(start) - BigInt(end) !== amount) return false;
    }
    return true;
  } catch (cause) {
    if (cause instanceof Error && /^CLOAK_SIMULATION_/.test(cause.message)) failure?.('CLOAK_SIMULATION_FAILED');
    else if (cause instanceof Error && /^(SOLANA_RPC_|TimeoutError|fetch failed)/.test(cause.message)) failure?.('CLOAK_RPC_UNAVAILABLE');
    return false;
  }
}
