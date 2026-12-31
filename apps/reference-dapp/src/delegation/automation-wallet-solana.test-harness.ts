// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002: Solana mainnet-beta and Jupiter, as in-memory doubles (tests only, MOCKED evidence). The ledger runs the instructions FloFi really compiles, all or none:
 * System `Transfer`, `CreateIdempotent`, `TransferChecked`, `CloseAccount`, Compute Budget, and Jupiter's `route_v2` read with the pinned IDL. An account that is not enough, not there or not signed for fails
 * the transaction, as on the network. SOL sent to a token account that already exists is NOT counted as wrapped until `SyncNative`, which is the case FloFi avoids.
 */
import { createHash } from 'node:crypto';
import { base58Encode, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU64, toBase64, u64Bytes, verifyEd25519, type JupiterHttp } from '@defi-workflow-engine/reference-compiler';
import { readAnchor } from './anchor-idl.ts';
import { accountOf, SOL_MINT, TOKEN_ACCOUNT_RENT } from './automation-wallet-solana.ts';
import { JUPITER_ROUTE_IDL } from './jupiter-route-idl.ts';

const SYSTEM = '11111111111111111111111111111111', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', BUDGET = 'ComputeBudget111111111111111111111111111111', JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', LOOKUP = 'AddressLookupTab1e1111111111111111111111111', EVENTS = 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const DECIMALS: Record<string, number> = { [SOL_MINT]: 9, [USDC_MINT]: 6, [USDT_MINT]: 6 };
const address = (seed: string) => base58Encode(createHash('sha256').update(seed).digest());
/** The table Jupiter's answer names: its mints and program are in it, as in a real one, and so is the wallet the test puts there. */
export const TABLE = address('lookup table'), /** A second one, there when a test fills it. */ TABLE_2 = address('second lookup table');
type Token = { mint: string; owner: string; amount: bigint };
type Account = { lamports: bigint; token?: Token };
type Landed = { raw: string; slot: number; height: number; err: unknown; fee: bigint; before: Map<string, Account>; after: Map<string, Account>; keys: string[] };

export function solanaDouble() {
  let accounts = new Map<string, Account>(), height = 1_000;
  const landed = new Map<string, Landed>(), state = { /** Units of the bought token for one whole unit of the sold one, by mint. */ price: { [SOL_MINT]: 60_000_000n, [USDC_MINT]: 16_000_000n } as Record<string, bigint>, sends: 0, /** The node takes the bytes and loses them. */ lose: false, down: false, table: [SOL_MINT, USDC_MINT, USDT_MINT, TOKEN, EVENTS] as string[], second: [] as string[], /** How many blocks finality is behind. */ lag: 0, /** Answers the next simulations with this error of the node's own. */ unseen: 0, /** What a dishonest route takes from the wallet's SOL. */ skim: 0n, /** Whether a simulation was ever given real signature bytes. */ shown: false };
  const tables = (): Record<string, string[]> => ({ [TABLE]: state.table, ...state.second.length ? { [TABLE_2]: state.second } : {} });
  const copy = () => new Map([...accounts].map(([k, v]) => [k, { lamports: v.lamports, ...v.token ? { token: { ...v.token } } : {} }]));
  const out = (mint: string, amount: bigint) => mint === SOL_MINT ? amount * state.price[SOL_MINT]! / 10n ** 9n : amount * state.price[USDC_MINT]! / 10n ** 6n;
  const need = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };
  /** Runs a transaction on a copy. Returns the state after it, or why it failed. */
  function run(message: Uint8Array): { next: Map<string, Account>; err: unknown; fee: bigint; keys: string[]; logs: string[] } {
    const m = parseMessageV0(message), payer = m.staticKeys[0]!, list = decompileMessageV0(m, tables()), before = accounts;
    let units = 200_000n, price = 0n;
    for (const ix of list) if (ix.programId === BUDGET) { if (ix.data[0] === 2) units = BigInt(new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(1, true)); if (ix.data[0] === 3) price = readU64(ix.data, 1); }
    const fee = 5_000n + (units * price + 999_999n) / 1_000_000n, paid = copy(), from = paid.get(payer);
    if (!from || from.lamports < fee) return { next: before, err: 'InsufficientFundsForFee', fee: 0n, keys: m.staticKeys, logs: [] };
    from.lamports -= fee;
    accounts = new Map([...paid].map(([k, v]) => [k, { lamports: v.lamports, ...v.token ? { token: { ...v.token } } : {} }]));
    const get = (key: string) => accounts.get(key) ?? accounts.set(key, { lamports: 0n }).get(key)!;
    try {
      for (const ix of list) {
        const at = (i: number) => ix.accounts[i]!.pubkey, signed = (key: string) => key === payer;
        if (ix.programId === BUDGET) continue;
        if (ix.programId === SYSTEM && ix.data[0] === 2) { const n = readU64(ix.data, 4); need(signed(at(0)) && !get(at(0)).token && get(at(0)).lamports >= n, 'lamports'); get(at(0)).lamports -= n; get(at(1)).lamports += n; continue; }
        if (ix.programId === ATA && ix.data[0] === 1) {
          const [funder, account, owner, mint] = [at(0), at(1), at(2), at(3)]; need(signed(funder) && account === accountOf(owner, mint), 'ata');
          const a = get(account); if (a.token) { need(a.token.owner === owner && a.token.mint === mint, 'IllegalOwner'); continue; }
          const short = a.lamports < TOKEN_ACCOUNT_RENT ? TOKEN_ACCOUNT_RENT - a.lamports : 0n; need(get(funder).lamports >= short, 'rent'); get(funder).lamports -= short; a.lamports += short;
          a.token = { mint, owner, amount: mint === SOL_MINT ? a.lamports - TOKEN_ACCOUNT_RENT : 0n }; continue;
        }
        if (ix.programId === TOKEN && ix.data[0] === 12) { const a = get(at(0)).token, b = get(at(2)).token, n = readU64(ix.data, 1); need(a && b && a.mint === at(1) && b.mint === at(1) && a.owner === at(3) && signed(at(3)) && a.amount >= n, 'token'); a!.amount -= n; b!.amount += n; continue; }
        if (ix.programId === TOKEN && ix.data[0] === 9) { const a = get(at(0)); need(a.token && a.token.owner === at(2) && signed(at(2)) && (a.token.mint === SOL_MINT || a.token.amount === 0n), 'close'); get(at(1)).lamports += a.lamports; accounts.delete(at(0)); continue; }
        if (ix.programId === JUPITER) {
          const r = readAnchor(JUPITER_ROUTE_IDL, ix); need(r, 'route'); const { user_transfer_authority: who, user_source_token_account: src, user_destination_token_account: via, destination_token_account: to, source_mint: sold, destination_mint: bought } = r!.accounts as Record<string, string>, n = r!.args.in_amount as bigint;
          const a = get(src!).token; need(signed(who!) && a && a.owner === who && a.mint === sold && a.amount >= n && get(via!).token?.owner === who && get(via!).token?.mint === bought, 'swap accounts');
          const got = out(sold!, n), least = ((r!.args.quoted_out_amount as bigint) * (10_000n - (r!.args.slippage_bps as bigint)) + 9_999n) / 10_000n; need(got >= least, 'SlippageToleranceExceeded');
          get(who!).lamports -= state.skim; a!.amount -= n; if (sold === SOL_MINT) get(src!).lamports -= n;
          if (bought === SOL_MINT) get(to!).lamports += got; else { need(get(to!).token?.mint === bought, 'destination'); get(to!).token!.amount += got; }
          continue;
        }
        throw new Error(`not modelled ${ix.programId}`);
      }
      const left = get(payer).lamports; need(left === 0n || left >= 890_880n, 'InsufficientFundsForRent');
      return { next: accounts, err: null, fee, keys: m.staticKeys, logs: [] };
    } catch (cause) { return { next: paid, err: { InstructionError: [0, String(cause)] }, fee, keys: m.staticKeys, logs: [String(cause)] }; } finally { accounts = before; }
  }
  /** An account as a node returns it. */
  const shown = (key: string, held = accounts) => {
    if (tables()[key]) { const data = Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(8, 0xff), Buffer.alloc(44), ...tables()[key]!.map(k => Buffer.from(publicKeyBytes(k)))]); return { lamports: 1, owner: LOOKUP, data: [data.toString('base64'), 'base64'] }; }
    if (DECIMALS[key] !== undefined) { const data = Buffer.alloc(82); data[44] = DECIMALS[key]!; data[45] = 1; return { lamports: 1, owner: TOKEN, data: [data.toString('base64'), 'base64'] }; }
    const a = held.get(key);
    if (!a || a.lamports === 0n && !a.token) return null;
    if (!a.token) return { lamports: Number(a.lamports), owner: SYSTEM, data: ['', 'base64'] };
    const data = Buffer.alloc(165); data.set(publicKeyBytes(a.token.mint), 0); data.set(publicKeyBytes(a.token.owner), 32); data.set(u64Bytes(a.token.amount), 64); data[108] = 1;
    return { lamports: Number(a.lamports), owner: TOKEN, data: [data.toString('base64'), 'base64'] };
  };
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    if (state.down) throw new Error('fetch failed');
    const context = { slot: height }, [first, second] = params as [unknown, { sigVerify?: boolean; accounts?: { addresses: string[] }; commitment?: string } | undefined];
    switch (method) {
      case 'getGenesisHash': return '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
      case 'getAccountInfo': return { context, value: shown(String(first)) };
      case 'getMultipleAccounts': return { context, value: (first as string[]).map(k => shown(k)) };
      case 'getBalance': return { context, value: Number(accounts.get(String(first))?.lamports ?? 0n) };
      case 'getLatestBlockhash': return { context, value: { blockhash: address(`block ${height}`), lastValidBlockHeight: height + 150 } };
      case 'getBlockHeight': return (first as { commitment?: string } | undefined)?.commitment === 'finalized' ? height - state.lag : height;
      case 'getEpochInfo': return { absoluteSlot: height - state.lag, blockHeight: height - state.lag };
      case 'simulateTransaction': {
        if (state.unseen > 0) { state.unseen -= 1; return { context, value: { err: 'BlockhashNotFound', logs: [], unitsConsumed: 0, accounts: null } }; }
        if (parseTransaction(fromBase64(first, 4_096)).signatures[0]!.some(Boolean)) state.shown = true;
        const wire = parseTransaction(fromBase64(first, 4_096)); if (second?.sigVerify && !verifyEd25519(wire.signatures[0]!, wire.message, parseMessageV0(wire.message).staticKeys[0]!)) return { context, value: { err: 'SignatureFailure', logs: [], unitsConsumed: 0 } };
        const r = run(wire.message); return { context, value: { err: r.err, logs: r.logs, unitsConsumed: 60_000, accounts: (second?.accounts?.addresses ?? []).map(k => shown(k, r.next)) } };
      }
      case 'sendTransaction': {
        const raw = String(first), wire = parseTransaction(fromBase64(raw, 4_096)), signature = base58Encode(wire.signatures[0]!), message = parseMessageV0(wire.message);
        state.sends += 1;
        if (!verifyEd25519(wire.signatures[0]!, wire.message, message.staticKeys[0]!)) throw new Error('Transaction signature verification failure');
        if (state.lose || landed.has(signature)) return signature;
        if (!Array.from({ length: 151 }, (_, i) => address(`block ${height - i}`)).includes(message.blockhash)) return signature;
        const before = copy(), r = run(wire.message); accounts = r.next; height += 1;
        landed.set(signature, { raw, slot: height, height, err: r.err, fee: r.fee, before, after: copy(), keys: r.keys });
        return signature;
      }
      case 'getSignatureStatuses': return { context, value: (first as string[]).map(s => { const t = landed.get(s); return t ? { slot: t.slot, err: t.err, confirmationStatus: t.height <= height - state.lag ? 'finalized' : 'confirmed' } : null; }) };
      case 'getTransaction': {
        const t = landed.get(String(first)); if (!t) return null;
        const side = (held: Map<string, Account>) => t.keys.flatMap((k, accountIndex) => { const token = held.get(k)?.token; return token ? [{ accountIndex, mint: token.mint, owner: token.owner, uiTokenAmount: { amount: token.amount.toString(), decimals: DECIMALS[token.mint] } }] : []; }), coins = (held: Map<string, Account>) => t.keys.map(k => Number(held.get(k)?.lamports ?? 0n));
        return { slot: t.slot, transaction: [t.raw, 'base64'], meta: { err: t.err, fee: Number(t.fee), preBalances: coins(t.before), postBalances: coins(t.after), preTokenBalances: side(t.before), postTokenBalances: side(t.after) } };
      }
      default: throw new Error(`METHOD_NOT_MODELED ${method}`);
    }
  };
  /** Jupiter's `/build`: one hop through a pinned venue, in the instruction the real one returns. */
  const asked: Record<string, string>[] = [], jupiter: JupiterHttp = async query => {
    asked.push(query);
    if (query.transactionVersion !== '0') throw new Error('JUPITER_ANSWERS_V1_WHEN_VERSION_0_IS_NOT_ASKED');
    const { inputMint, outputMint, amount, taker, slippageBps } = query as Record<string, string>, quoted = out(inputMint!, BigInt(amount!)), bps = Number(slippageBps), key = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
    const data = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20, ...u64Bytes(BigInt(amount!)), ...u64Bytes(quoted), bps & 255, bps >> 8, 0, 0, 0, 0, 1, 0, 0, 0, 17, 1, 0x10, 0x27, 0, 1]), src = accountOf(taker!, inputMint!), via = accountOf(taker!, outputMint!);
    return { inputMint, outputMint, inAmount: amount, outAmount: quoted.toString(), otherAmountThreshold: ((quoted * BigInt(10_000 - bps) + 9_999n) / 10_000n).toString(), swapMode: 'ExactIn', slippageBps: bps, priceImpactPct: '0', routePlan: [{ bps: 10_000, swapInfo: { label: 'Whirlpool', ammKey: address('pool'), inputMint, outputMint, inAmount: amount, outAmount: quoted.toString() } }],
      computeBudgetInstructions: [{ programId: BUDGET, accounts: [], data: toBase64(Uint8Array.from([3, ...u64Bytes(50_000n)])) }], setupInstructions: [], otherInstructions: [], cleanupInstruction: null, tipInstruction: null, addressesByLookupTableAddress: tables(),
      swapInstruction: { programId: JUPITER, data: toBase64(data), accounts: [key(taker!, true), key(src, false, true), key(via, false, true), key(inputMint!), key(outputMint!), key(TOKEN), key(TOKEN), key(query.nativeDestinationAccount ?? query.destinationTokenAccount!, false, true), key(EVENTS), key(JUPITER), key(address('pool'), false, true)] } };
  };
  return { rpc, jupiter, asked, state, landed,
    fund(wallet: string, lamports: bigint, tokens: Readonly<Record<string, bigint>> = {}) { accounts.set(wallet, { lamports }); for (const [mint, amount] of Object.entries(tokens)) accounts.set(accountOf(wallet, mint), { lamports: TOKEN_ACCOUNT_RENT, token: { mint, owner: wallet, amount } }); },
    /** Anyone can send SOL to an address, also to one where a token account will be. */ gift(to: string, lamports: bigint) { const a = accounts.get(to); accounts.set(to, { ...a, lamports: (a?.lamports ?? 0n) + lamports }); }, /** An owner made to sign their token account away. */ take(owner: string, mint: string, by: string) { accounts.set(accountOf(owner, mint), { lamports: TOKEN_ACCOUNT_RENT, token: { mint, owner: by, amount: 0n } }); },
    /** Its owner closes an empty one. */ close(owner: string, mint: string) { accounts.delete(accountOf(owner, mint)); },
    /** Anyone can open an account for a wallet, before the wallet needs it. */ open(owner: string, mint: string) { accounts.set(accountOf(owner, mint), { lamports: TOKEN_ACCOUNT_RENT, token: { mint, owner, amount: 0n } }); },
    lamports: (wallet: string) => accounts.get(wallet)?.lamports ?? 0n, tokens: (owner: string, mint: string) => accounts.get(accountOf(owner, mint))?.token?.amount ?? 0n, has: (key: string) => accounts.has(key), blocks(n: number) { height += n; }, run };
}
