// SPDX-License-Identifier: AGPL-3.0-only
// Test-only validator + relay. No upstream sockets. Use the actual SDK, browser signer,
// server pre-sign review, signed RPC policy and recovery from the signed note.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { expect, type Page } from '@playwright/test';
import * as sdk from '@cloak.dev/sdk';
import { SOLANA_MAINNET_TOKENS, JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { TOKEN_PROGRAM, associatedTokenAddress, base58Encode, createMockedSolanaWallet, encodeMockedLookupTable,
  parseMessageV0, parseTransaction, publicKeyBytes, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';

type Wallet = ReturnType<typeof createMockedSolanaWallet>;
const system = '11111111111111111111111111111111';
const account = (owner: string, data = new Uint8Array() as Uint8Array, lamports = 1) =>
  ({ owner, data: [Buffer.from(data).toString('base64'), 'base64'], lamports, executable: false, rentEpoch: 0, space: data.length });
const table = base58Encode(new Uint8Array(32).fill(13)), blockhash = base58Encode(new Uint8Array(32).fill(17));
const extra = base58Encode(new Uint8Array(32).fill(19));
const context = { slot: 483_000_000 };
const result = (value: unknown) => ({ context, value });
export type Fault = 'none' | 'simulation' | 'relay' | 'wallet' | 'lost' | 'preparation' | 'registration';

export async function replayDeposit(page: Page, wallet: Wallet, asset: 'SOL' | 'USDC', fault: Fault) {
  const oracle = createMockedSolanaWallet();
  const amount = asset === 'SOL' ? 13_706_794n : 2_000_000n;
  const mint = sdk.toAddress(SOLANA_MAINNET_TOKENS[asset].mint);
  const ata = (owner: string) => associatedTokenAddress(owner, mint, TOKEN_PROGRAM, 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  const { pool, treasury, merkleTree, vaultAuthority } = await sdk.getShieldPoolPDAs(sdk.CLOAK_PROGRAM_ID, mint);
  const addresses = [pool, treasury, merkleTree, system, 'Sysvar1nstructions1111111111111111111111111',
    vaultAuthority, ata(vaultAuthority), TOKEN_PROGRAM, ata(wallet.owner)];
  const lookup = account('AddressLookupTab1e1111111111111111111111111', encodeMockedLookupTable(addresses));
  // SPL deposits exceed the packet limit with the relay's static table. The relay then publishes a per-deposit
  // table of this deposit's nullifier, risk-nonce and depositor accounts (served here once requested).
  let supplemental: ReturnType<typeof account> | null = null;
  const balance = (after: boolean) => {
    const sol = account(system, undefined, 1_000_000_000 - (after ? 130_000 + (asset === 'SOL' ? Number(amount) : 0) : 0));
    if (asset === 'SOL') return [sol];
    const token = Buffer.alloc(165);
    token.set(publicKeyBytes(mint)); token.set(publicKeyBytes(wallet.owner), 32);
    token.writeBigUInt64LE(10_000_000n - (after ? amount : 0n), 64);
    return [sol, account(TOKEN_PROGRAM, token, 2_039_280)];
  };
  const events: string[] = [];
  let simulated = '', signed = '', commitment = '', signature = '', submitted = 0;
  let observed = fault !== 'lost';
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, params } = JSON.parse(body);
    events.push('validator.' + method);
    const reply = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: value }));
    if (method === 'getGenesisHash') return reply(JUPITER_SOLANA_MAINNET.genesisHash);
    if (method === 'getMultipleAccounts' && [table, extra].includes(params[0][0]))
      return reply(result((params[0] as string[]).map(key => key === table ? lookup : key === extra ? supplemental : null)));
    if (method === 'getMultipleAccounts' && params[0][0] === wallet.owner) return reply(result(balance(false)));
    if (method === 'simulateTransaction' && params[1].accounts.addresses[0] === wallet.owner) {
      simulated = params[0];
      return reply(result({ unitsConsumed: 890_000, err: fault === 'simulation' ? 'failure' : null, accounts: balance(true) }));
    }
    if (method === 'sendTransaction' && signed && params[0] === signed) {
      submitted++;
      const tx = parseTransaction(Buffer.from(signed, 'base64'));
      if (verifyEd25519(tx.signatures[0]!, tx.message, wallet.owner)) {
        signature = base58Encode(tx.signatures[0]!);
        if (fault === 'lost') return res.destroy();
        return reply(signature);
      }
    }
    res.writeHead(403).end();
  });
  upstream.listen(8584, '127.0.0.1');
  await once(upstream, 'listening');
  page.once('close', () => upstream.close());
  const headers = { 'access-control-allow-origin': '*' };
  const relay = sdk.CLOAK_PRODUCTION_RELAY_URL;
  const ctx = page.context();
  await ctx.route(relay + '/viewing-key/register', route => {
    events.push('register');
    return route.fulfill({ headers, status: fault === 'registration' ? 403 : 200, json: {} });
  });
  for (const path of ['transaction_js/transaction.wasm', 'transaction_final.zkey']) {
    await ctx.route('https://storage.googleapis.com/cloak-circuits/circuits/0.2.0/' + path, async route => {
      events.push('circuit');
      await route.fulfill({ headers, body: await readFile(process.env.FLOFI_CLOAK_TEST_CIRCUITS + '/' + path) });
    });
  }
  await ctx.route(relay + '/health', route => route.fulfill({ headers, json: { tx_alt_addresses: [table] } }));
  await ctx.route(relay + '/supplemental-alt', async route => {
    events.push('supplemental');
    const body = route.request().postDataJSON() as { mint: string; nullifiers: string[]; bind0: string; depositor: string };
    if (fault === 'relay' || body.mint !== mint || body.depositor !== wallet.owner || body.nullifiers.length !== 2)
      return route.fulfill({ headers, status: 403, json: {} });
    const pda = async (seeds: (string | Uint8Array)[]) => (await sdk.findProgramAddress(seeds, sdk.CLOAK_PROGRAM_ID))[0];
    supplemental = account('AddressLookupTab1e1111111111111111111111111', encodeMockedLookupTable([
      ...await Promise.all(body.nullifiers.map(hex => pda(['nullifier', sdk.addressBytes(pool), Buffer.from(hex, 'hex')]))),
      await pda(['risk_nonce', Buffer.from(body.bind0, 'hex')]), ata(wallet.owner)]));
    return route.fulfill({ headers, json: { table: extra } });
  });
  await ctx.route(relay + '/range-quote?*', route => {
    events.push('quote');
    const params = new URL(route.request().url()).searchParams;
    if (fault === 'relay' || params.get('wallet') !== wallet.owner || params.get('amount') !== String(amount) || params.get('pool_mint') !== mint)
      return route.fulfill({ headers, status: 403, json: {} });
    commitment = params.get('commitment')!;
    const quote = Buffer.alloc(146);
    quote[0] = 1;
    quote.set(sdk.bigintToBytes32(4n), 82);
    quote.set(Buffer.from(commitment, 'hex'), 114);
    return route.fulfill({ headers, json: { message: quote.toString('hex'), signer_pubkey: oracle.owner,
      signature: Buffer.from(oracle.signMessage(quote)).toString('base64') } });
  });
  return { events, amount, mint, merkleTree, get submitted() { return submitted; },
    observe() { observed = true; },
    sign(bytes: number[]) {
      events.push('wallet');
      const wire = Buffer.from(bytes);
      const message = parseMessageV0(parseTransaction(wire).message);
      const deposit = message.instructions.at(-1)!;
      if (!simulated || simulated !== wire.toString('base64') || message.staticKeys[0] !== wallet.owner ||
        message.staticKeys[deposit.programIdIndex] !== sdk.CLOAK_PROGRAM_ID || message.blockhash !== blockhash ||
        Buffer.from(deposit.data).readBigUInt64LE(289) !== amount || Buffer.from(deposit.data.slice(425,457)).toString('hex') !== commitment)
        throw Error('UNREVIEWED_BYTES');
      if (fault === 'wallet') throw Error('User rejected the request');
      signed = wallet.sign(simulated);
      return Array.from(Buffer.from(signed, 'base64'));
    },
    note(leaf: number): sdk.NoteIndexTxItem | null {
      if (!signature || !observed) return null;
      const tx = parseTransaction(Buffer.from(signed, 'base64'));
      const data = parseMessageV0(tx.message).instructions.at(-1)!.data;
      return { kind: 1, mint: sdk.addressBytes(mint), slot: BigInt(context.slot), blockPos: 0, ixTag: 0, publicAmount: amount,
        nullifier0: data.slice(361,393), nullifier1: data.slice(393,425), comm0: data.slice(425,457), leaf0: BigInt(leaf),
        comm1: new Uint8Array(32), leaf1: sdk.NOTE_INDEX_NO_LEAF, noteSource: 1, note: data.slice(524), signature: tx.signatures[0]! };
    },
    rpc(method: string, params: unknown[]) {
      events.push(method);
      // The SDK preflights a single zero-value padding input before proving. Its marker is absent.
      if (method === 'getMultipleAccounts' && (params[0] as string[]).length === 1 && !signature) return result([null]);
      if (method === 'getBlockHeight') return 100;
      if (method === 'getLatestBlockhash' && fault !== 'preparation') return result({ blockhash, lastValidBlockHeight: 250 });
      if (method === 'getAccountInfo' && params[0] === table) return result(lookup);
      if (method === 'getAccountInfo' && params[0] === extra) return result(supplemental);
      if (method === 'getTokenAccountsByOwner' && asset === 'USDC') return result([{ pubkey: ata(wallet.owner), account: {
        ...account(TOKEN_PROGRAM), data: { parsed: { info: { owner: wallet.owner, mint, state: 'initialized', tokenAmount: { amount: '10000000', decimals: 6 } } } } } }]);
      if (method === 'getSignatureStatuses') {
        expect((params[0] as string[])[0] === signature).toBe(true);
        return result([observed ? { confirmationStatus: 'finalized', err: null, slot: context.slot, confirmations: null } : null]);
      }
      if (method === 'getEpochInfo') return { absoluteSlot: context.slot, blockHeight: 101 };
      if (method === 'getMultipleAccounts' && (params[0] as string[]).length === 2 && signature)
        return result([0,1].map(() => observed ? account(sdk.CLOAK_PROGRAM_ID, Uint8Array.of(1)) : null));
      return undefined;
    } };
}
