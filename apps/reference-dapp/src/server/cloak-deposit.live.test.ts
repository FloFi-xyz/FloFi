// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-010 P07 operator evidence, never part of CI (`*.live.test.ts` is excluded from `pnpm test`): the deposit policy the route and
 * the pre-sign review enforce, checked against deposits other people already finalized on Solana Mainnet. Read-only: public transactions and
 * their lookup tables are fetched, nothing is built, signed, simulated on chain or sent. The review leg replays each transaction's recorded
 * balances through the same debit rules a pre-sign simulation feeds.
 * Run: FLOFI_CLOAK_LIVE=1 pnpm exec vitest run apps/reference-dapp/src/server/cloak-deposit.live.test.ts
 */
import { expect, it } from 'vitest';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, parseMessageV0, parseTransaction, publicKeyBytes, readU64, TOKEN_PROGRAM, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { validateCloakDeposit, type ManagedDeposit } from './cloak-deposit';
import { CLOAK_PROGRAM, cloakTransactionAllowed } from './cloak-rpc';
import { createSolanaRpc } from './solana-rpc';

const SYSTEM = '11111111111111111111111111111111', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
type Meta = { err: unknown; fee: number; computeUnitsConsumed?: number; preBalances: number[]; postBalances: number[];
  loadedAddresses?: { writable: string[]; readonly: string[] };
  preTokenBalances?: { accountIndex: number; uiTokenAmount: { amount: string } }[]; postTokenBalances?: { accountIndex: number; uiTokenAmount: { amount: string } }[] };

it.skipIf(process.env.FLOFI_CLOAK_LIVE !== '1')('accepts finalized Mainnet Cloak deposits and refuses every other Cloak transaction shape', async () => {
  const live = createSolanaRpc(JUPITER_SOLANA_MAINNET.rpc, false);
  const pause = () => new Promise(resolve => setTimeout(resolve, 300));
  const read = async (method: string, params: readonly unknown[]) => {
    for (let attempt = 0; ; attempt++) {
      try { return await live(method, params); } catch (cause) { if (attempt === 4) throw cause; await new Promise(resolve => setTimeout(resolve, 2_000 * (attempt + 1))); }
    }
  };
  const signatures = await read('getSignaturesForAddress', [CLOAK_PROGRAM, { limit: 300 }]) as { signature: string; err: unknown }[];
  const seen = { SOL: 0, USDC: 0, USDT: 0 }, costs: string[] = [];
  let refused = 0;
  for (const { signature, err } of signatures) {
    if (err) continue;
    await pause();
    const found = await read('getTransaction', [signature, { encoding: 'base64', maxSupportedTransactionVersion: 1, commitment: 'finalized' }]) as
      { version: unknown; meta: Meta; transaction: [string, string] } | null;
    if (!found || found.meta.err) continue;
    const wire = found.transaction[0], bytes = Uint8Array.from(Buffer.from(wire, 'base64'));
    // Relay-submitted spends, v1 messages and other integrations' bundles are not what a FloFi browser signs: the policy must refuse them.
    const message = found.version === 0 ? (() => { try { return parseMessageV0(parseTransaction(bytes).message); } catch { return null; } })() : null;
    const data = message?.instructions.at(-1)?.data;
    const deposit = !!message && !!data && data.length === 581 && message.header[0] === 1 && message.staticKeys[message.instructions.at(-1)!.programIdIndex] === CLOAK_PROGRAM
      && readU64(data.subarray(257, 521), 32) < 1n << 63n;
    const payer = message?.staticKeys[0] ?? '';
    // Cloak has pools FloFi does not offer. A deposit into one of them is refused like any other shape.
    const asset = deposit ? (['SOL', 'USDC', 'USDT'] as const).find(symbol => {
      const field = BigInt('0x' + Buffer.from(publicKeyBytes(SOLANA_MAINNET_TOKENS[symbol].mint)).toString('hex')) % 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
      return field === BigInt('0x' + Buffer.from(data!.subarray(257 + 72, 257 + 104)).toString('hex'));
    }) : undefined;
    if (!asset) {
      expect(await validateCloakDeposit(wire, payer, undefined, live)).toBe(false);
      refused++;
      continue;
    }
    if (seen[asset] >= 4) continue;
    expect(cloakTransactionAllowed(wire)).toBe(true);
    await pause();
    expect(await validateCloakDeposit(wire, payer, undefined, live)).toBe(true);

    // The same bytes without a signature, with the review a browser would submit before the wallet prompt.
    const inputs = data!.subarray(257, 521), amount = readU64(inputs, 32);
    const review: ManagedDeposit = { id: 'a'.repeat(32), wallet: payer, asset, amount: String(amount), commitment: Buffer.from(inputs.subarray(168, 200)).toString('hex'), expiresAt: Date.now() + 60_000 };
    const unsigned = bytes.slice();
    unsigned.fill(0, 1, 65);
    const keys = [...message!.staticKeys, ...found.meta.loadedAddresses?.writable ?? [], ...found.meta.loadedAddresses?.readonly ?? []];
    const mint = SOLANA_MAINNET_TOKENS[asset].mint, source = asset === 'SOL' ? null : associatedTokenAddress(payer, mint, TOKEN_PROGRAM, ATA);
    const token = (balances: Meta['preTokenBalances']) => {
      const account = Buffer.alloc(165);
      account.set(publicKeyBytes(mint));
      account.set(publicKeyBytes(payer), 32);
      account.writeBigUInt64LE(BigInt(balances?.find(entry => keys[entry.accountIndex] === source)?.uiTokenAmount.amount ?? '0'), 64);
      return { owner: TOKEN_PROGRAM, lamports: 2_039_280, data: [account.toString('base64'), 'base64'] };
    };
    const state = (lamports: number, tokens: Meta['preTokenBalances']) => [{ owner: SYSTEM, lamports, data: ['', 'base64'] }, ...source ? [token(tokens)] : []];
    const replay: SolanaRpc = async (method, params) => {
      if (method === 'simulateTransaction') return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: found.meta.computeUnitsConsumed ?? 1,
        accounts: state(found.meta.postBalances[0]!, found.meta.postTokenBalances) } };
      if (method === 'getMultipleAccounts' && (params[0] as string[])[0] === payer) return { context: { slot: 1 }, value: state(found.meta.preBalances[0]!, found.meta.preTokenBalances) };
      return read(method, params);
    };
    const reviewWire = Buffer.from(unsigned).toString('base64');
    expect(await validateCloakDeposit(reviewWire, payer, review, replay, true)).toBe(true);
    expect(await validateCloakDeposit(reviewWire, payer, { ...review, amount: String(amount + 1n) }, replay, true)).toBe(false);
    expect(await validateCloakDeposit(reviewWire, payer, { ...review, commitment: review.commitment.replace(/.$/, digit => digit === '0' ? '1' : '0') }, replay, true)).toBe(false);
    seen[asset]++;
    costs.push(`${asset} instructions=${message!.instructions.length} lookups=${message!.lookups.length} walletCostLamports=${
      BigInt(found.meta.preBalances[0]!) - BigInt(found.meta.postBalances[0]!) - (asset === 'SOL' ? amount : 0n)}`);
  }
  console.info('live Cloak deposits', { accepted: seen, refusedOtherShapes: refused, costs });
  expect(seen.SOL + seen.USDC + seen.USDT).toBeGreaterThan(0);
}, 600_000);
