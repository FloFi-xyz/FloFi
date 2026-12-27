// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012, Solana): what an automation wallet may sign on Solana, instruction by instruction, and the policy that says it. Pure: no key, no network.
 *
 * Privy evaluates EVERY instruction of a Solana transaction and refuses the transaction unless each one is allowed. So a permission is a short list of instructions, each with its accounts and its
 * amount fixed, and whatever is not on it is refused: another program, `Approve`, `SetAuthority`, a durable nonce, a transfer anywhere else.
 *
 * A matching rule can be used repeatedly. This policy alone cannot cap a whole message. Preserve it for old grants and loopback tests only.
 * readRun independently requires a single exact debit (plus one wrap where needed), the required accounts and no trailing instructions.
 *
 *   a payment   System `Transfer` (SOL) or `TransferChecked` (a token): from this wallet, to this recipient, at most this amount
 *   a swap      Jupiter `route_v2`: from this wallet's own account of what is sold, into the OWNER's account of what is bought, at most this amount, and at least so much back. The bound on what
 *               comes back is two arguments of the instruction, the quoted amount and the slippage under it, and Jupiter's program holds the swap to both
 *   an account  the token accounts those two need, each by its own address. The instruction is in every run, also for an account that is there: it fails when the account no longer belongs to who it is
 *               for (an owner can be made to sign one away), so nothing is ever paid into one that somebody else took
 *   fees        Compute Budget, its two instructions and no other: the units, and the bid for each, up to a ceiling. Those ceilings are per instruction,
 *               so the owner's own ceiling per run is FloFi's check and the balance is the limit, as with gas on the other networks
 *
 * Addresses that a condition reads are kept in the transaction itself: Privy does not look into address lookup tables and refuses when it would have to (`pinned`).
 */
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TRANSFER, solanaTokenOn } from '@defi-workflow-engine/action-registry';
import { base58Encode, fromBase64, parseTransaction, toBase64, verifyEd25519, associatedTokenAddress, readU64, solanaAddress, solanaKeyOnCurve, solanaTokenAmount, u32Bytes, u64Bytes, type RawSolanaAccount, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { readAnchor, type AnchorIdl } from './anchor-idl.ts';
import { JUPITER_ROUTE_IDL } from './jupiter-route-idl.ts';

export const SOLANA_CHAIN = JUPITER_SOLANA_MAINNET.chain;
const P = { ...SOLANA_MAINNET_TRANSFER.programs, jupiter: JUPITER_SOLANA_MAINNET.programs.jupiter, events: JUPITER_SOLANA_MAINNET.programs.jupiterEventAuthority };
/** SOL inside a swap is the wrapped mint; the wallet and the owner only ever hold SOL. */
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
/** What a token account keeps while it exists. Wrapping SOL sets it aside on top of the amount, and closing the account gives it back. */
export const TOKEN_ACCOUNT_RENT = 2_039_280n;
/** What an address with no data keeps to exist. A wallet left with less, and not with nothing, is refused by the network. */
const WALLET_RENT = 890_880n;
/** What a run needs in the wallet and does not spend: what keeps the wallet itself, and, where SOL is sold, what its wrapped account sets aside until it is closed. */
export const keptBack = (call: SolanaCall): bigint => WALLET_RENT + (call.kind === 'JUPITER_SWAP' && call.inputMint === SOL_MINT ? TOKEN_ACCOUNT_RENT : 0n);
/** The most a compute unit may bid, in micro-lamports: a fee is never raised past this whatever a provider suggests. */
export const MAX_UNIT_PRICE = 50_000_000n;

/** One exact thing the wallet may do. Amounts are native units. `recipient`: the payee, or the owner's own wallet for a swap. */
export type SolanaCall =
  | { readonly kind: 'SOL_TRANSFER'; readonly recipient: string; readonly amount: string }
  | { readonly kind: 'SPL_TRANSFER'; readonly mint: string; readonly decimals: number; readonly recipient: string; readonly amount: string }
  | { readonly kind: 'JUPITER_SWAP'; readonly inputMint: string; readonly outputMint: string; readonly recipient: string; readonly amount: string; readonly minimum: string; readonly slippageBps: number };
export const isSolanaCall = (call: { readonly kind: string }): call is SolanaCall => call.kind === 'SOL_TRANSFER' || call.kind === 'SPL_TRANSFER' || call.kind === 'JUPITER_SWAP';
export const accountOf = (owner: string, mint: string): string => associatedTokenAddress(owner, mint, P.token, P.associatedToken);
/** Whether a token account is there. SOL alone at its address is not one: anyone can send some to an account that was never opened, and it is opened all the same. */
export const isOpen = (a: RawSolanaAccount): boolean => !!a && a.owner === P.token && a.data.length > 0;
/** What a token account holds, and nothing where there is none yet. An account that is not `owner`'s, or of another token, is an error. */
export const heldIn = (a: RawSolanaAccount, owner: string, mint: string): bigint => !a || a.owner === P.system && !a.data.length ? 0n : BigInt(solanaTokenAmount(a, owner, mint) ?? '0');
/** A listed token of the classic SPL Token program, or SOL. A mint known only by its address is not one: nothing here has read it. */
export const solanaAsset = (mint: string, decimals: number) => { const token = solanaTokenOn(SOLANA_CHAIN, mint); return token && token.decimals === decimals ? token : null; };
export function solanaRecipient(value: unknown): string | null { try { const key = solanaAddress(value); return solanaKeyOnCurve(key) && !/^1{32}$/.test(key) ? key : null; } catch { return null; } }
/** What is swapped has to be quoted at this or more, so that what the slippage leaves is never under the owner's minimum. */
export const quotedFloor = (call: { readonly minimum: string; readonly slippageBps: number }): bigint => { const kept = BigInt(10_000 - call.slippageBps); return (BigInt(call.minimum) * 10_000n + kept - 1n) / kept; };

export type SolanaAccounts = { /** Token accounts the run needs, each the one address its owner and mint give. */ readonly open: readonly { readonly address: string; readonly owner: string; readonly mint: string }[];
  /** The wallet's account of what is spent (null: SOL itself). */ readonly source: string | null; /** Where the value ends: a wallet for SOL, a token account for a token. */ readonly destination: string;
  /** The wallet's own account a swap passes what it buys through. */ readonly transit: string | null; /** The wrapped account of a sale of SOL. It exists only inside the transaction. */ readonly wrapped: string | null };
export function accountsOf(call: SolanaCall, wallet: string): SolanaAccounts {
  const open = (owner: string, mint: string) => ({ address: accountOf(owner, mint), owner, mint });
  if (call.kind === 'SOL_TRANSFER') return { open: [], source: null, destination: call.recipient, transit: null, wrapped: null };
  if (call.kind === 'SPL_TRANSFER') { const to = open(call.recipient, call.mint); return { open: [to], source: accountOf(wallet, call.mint), destination: to.address, transit: null, wrapped: null }; }
  const from = open(wallet, call.inputMint), via = open(wallet, call.outputMint), home = open(call.recipient, call.outputMint), sellsSol = call.inputMint === SOL_MINT, buysSol = call.outputMint === SOL_MINT;
  return { open: [...sellsSol ? [from] : [], via, ...buysSol ? [] : [home]], source: from.address, destination: buysSol ? call.recipient : home.address, transit: via.address, wrapped: sellsSol ? from.address : null };
}
/** The addresses the policy reads: never left to a lookup table. */
export const pinned = (call: SolanaCall, wallet: string): ReadonlySet<string> => { const a = accountsOf(call, wallet); return new Set([wallet, call.recipient, a.destination, ...call.kind === 'JUPITER_SWAP' ? [call.outputMint] : [], ...[a.source, a.transit, a.wrapped].filter(x => x !== null), ...a.open.map(o => o.address)]); };

// ── The policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Source = 'solana_program_instruction' | 'solana_system_program_instruction' | 'solana_token_program_instruction' | 'solana_instruction_data';
export type SolanaCondition = { readonly field_source: Source; readonly field: string; readonly operator: 'eq' | 'lte' | 'gte' | 'in'; readonly value: string | readonly string[]; readonly idl?: AnchorIdl };
/**
 * `CreateIdempotent` of the Associated Token Account program, written as an IDL: one instruction, whose data is the single byte 1. A condition on it matches by that byte and reads the account in the
 * second place. It is always paired with the program, as Privy asks.
 */
export const OPEN_ACCOUNT_IDL: AnchorIdl = { instructions: [{ name: 'create_idempotent', discriminator: [1], accounts: ['payer', 'associated_token_account', 'owner', 'mint', 'system_program', 'token_program'].map(name => ({ name })), args: [] }], types: [] };
/** The two Compute Budget instructions a run has, in the same form: each begins with one byte, and carries one number. */
export const NETWORK_FEE_IDL: AnchorIdl = { instructions: [{ name: 'set_compute_unit_limit', discriminator: [2], accounts: [], args: [{ name: 'units', type: 'u32' }] }, { name: 'set_compute_unit_price', discriminator: [3], accounts: [], args: [{ name: 'micro_lamports', type: 'u64' }] }], types: [] };
/** The most units a run asks for. */
export const mostUnits = (call: SolanaCall): number => call.kind === 'JUPITER_SWAP' ? JUPITER_SOLANA_MAINNET.maximumComputeUnits : SOLANA_MAINNET_TRANSFER.maximumComputeUnits;
const program = (id: string): SolanaCondition => ({ field_source: 'solana_program_instruction', field: 'programId', operator: 'eq', value: id });
const system = (field: string, operator: 'eq' | 'lte', value: string): SolanaCondition => ({ field_source: 'solana_system_program_instruction', field, operator, value });
const token = (field: string, operator: 'eq' | 'lte', value: string): SolanaCondition => ({ field_source: 'solana_token_program_instruction', field, operator, value });
const route = (field: string, operator: 'eq' | 'lte' | 'gte', value: string): SolanaCondition => ({ field_source: 'solana_instruction_data', field: `route_v2.${field}`, operator, value, idl: JUPITER_ROUTE_IDL });
/** Every instruction the wallet may sign, by what must be true of it. The caller adds the last day to each. */
export function solanaRules(call: SolanaCall, wallet: string): readonly { readonly name: string; readonly conditions: readonly SolanaCondition[] }[] {
  const a = accountsOf(call, wallet), bid = (name: string, field: string, most: string) => ({ name, conditions: [program(P.computeBudget), { field_source: 'solana_instruction_data' as const, field, operator: 'lte' as const, value: most, idl: NETWORK_FEE_IDL }] });
  const fees = [bid('Network fee units', 'set_compute_unit_limit.args.units', String(mostUnits(call))), bid('Network fee price', 'set_compute_unit_price.args.micro_lamports', MAX_UNIT_PRICE.toString())];
  const open = a.open.length ? [{ name: 'Token account', conditions: [program(P.associatedToken), { field_source: 'solana_instruction_data' as const, field: 'create_idempotent.accounts.associated_token_account', operator: 'in' as const, value: a.open.map(o => o.address), idl: OPEN_ACCOUNT_IDL }] }] : [];
  const sol = (name: string, to: string, most: bigint) => ({ name, conditions: [system('Transfer.from', 'eq', wallet), system('Transfer.to', 'eq', to), system('Transfer.lamports', 'lte', most.toString())] });
  if (call.kind === 'SOL_TRANSFER') return [...fees, sol('Send', call.recipient, BigInt(call.amount))];
  if (call.kind === 'SPL_TRANSFER') return [...fees, ...open, { name: 'Send', conditions: [token('TransferChecked.source', 'eq', a.source!), token('TransferChecked.mint', 'eq', call.mint), token('TransferChecked.destination', 'eq', a.destination),
    token('TransferChecked.authority', 'eq', wallet), token('TransferChecked.amount', 'lte', call.amount)] }];
  return [...fees, ...open, ...a.wrapped ? [sol('Wrap', a.wrapped, BigInt(call.amount) + TOKEN_ACCOUNT_RENT), { name: 'Unwrap', conditions: [token('CloseAccount.account', 'eq', a.wrapped), token('CloseAccount.destination', 'eq', wallet)] }] : [],
    { name: 'Swap', conditions: [program(P.jupiter), route('accounts.user_source_token_account', 'eq', a.source!), route('accounts.user_destination_token_account', 'eq', a.transit!), route('accounts.destination_token_account', 'eq', a.destination),
      // Named too: SOL ends in a wallet, which says nothing about its mint, and the quoted amount is counted in units of this one.
      route('accounts.destination_mint', 'eq', call.outputMint), route('args.in_amount', 'lte', call.amount),
      route('args.quoted_out_amount', 'gte', quotedFloor(call).toString()), route('args.slippage_bps', 'lte', String(call.slippageBps)), route('args.platform_fee_bps', 'eq', '0'), route('args.positive_slippage_bps', 'eq', '0')] }];
}

// ── The transaction ────────────────────────────────────────────────────────────────────────────────────────────────────────
const meta = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
const same = (a: Uint8Array, b: readonly number[]) => a.length === b.length && b.every((byte, i) => a[i] === byte);
const transferSol = (from: string, to: string, lamports: bigint): SolanaInstruction => ({ programId: P.system, accounts: [meta(from, true, true), meta(to, false, true)], data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(lamports)]) });
export const transferToken = (from: string, mint: string, to: string, authority: string, amount: bigint, decimals: number): SolanaInstruction => ({ programId: P.token, accounts: [meta(from, false, true), meta(mint), meta(to, false, true), meta(authority, true)], data: Uint8Array.from([12, ...u64Bytes(amount), decimals]) });
export const openAccount = (payer: string, o: { readonly address: string; readonly owner: string; readonly mint: string }): SolanaInstruction => ({ programId: P.associatedToken, accounts: [meta(payer, true, true), meta(o.address, false, true), meta(o.owner), meta(o.mint), meta(P.system), meta(P.token)], data: Uint8Array.of(1) });
export { transferSol };
/** Closes the wrapped account into the wallet: at the end of a sale, and first when somebody else already opened it (anyone can), because then what is sent to it would not be counted. */
const unwrap = (wrapped: string, wallet: string): SolanaInstruction => ({ programId: P.token, accounts: [meta(wrapped, false, true), meta(wallet, false, true), meta(wallet, true)], data: Uint8Array.of(9) });
const budget = (units: number, price: bigint): SolanaInstruction[] => [{ programId: P.computeBudget, accounts: [], data: Uint8Array.from([2, ...u32Bytes(units)]) }, ...price > 0n ? [{ programId: P.computeBudget, accounts: [], data: Uint8Array.from([3, ...u64Bytes(price)]) }] : []];
/**
 * The instructions of one run, in order. SOL is wrapped by funding the account BEFORE it is opened, which is when the token program counts what it holds, so no `SyncNative` is needed (Privy lists no
 * condition for that one); the account is closed again in the same transaction.
 */
export function solanaInstructions(call: SolanaCall, wallet: string, run: { readonly units: number; readonly price: bigint; /** Accounts of `open` the chain does not have yet: whether the wrapped one has to be closed first. */ readonly missing: ReadonlySet<string>; readonly swap?: SolanaInstruction | undefined }): SolanaInstruction[] {
  const a = accountsOf(call, wallet), amount = BigInt(call.amount), opened = a.open.map(o => openAccount(wallet, o)), fees = budget(run.units, run.price);
  if (call.kind === 'SOL_TRANSFER') return [...fees, transferSol(wallet, call.recipient, amount)];
  if (call.kind === 'SPL_TRANSFER') return [...fees, ...opened, transferToken(a.source!, call.mint, a.destination, wallet, amount, call.decimals)];
  if (!run.swap) throw new Error('JUPITER_INSTRUCTION_INVALID');
  return [...fees, ...a.wrapped ? [...run.missing.has(a.wrapped) ? [] : [unwrap(a.wrapped, wallet)], transferSol(wallet, a.wrapped, amount + TOKEN_ACCOUNT_RENT)] : [], ...opened, run.swap, ...a.wrapped ? [unwrap(a.wrapped, wallet)] : []];
}
/** What a Jupiter instruction does, when it is exactly the swap of this grant; null for anything else. The least that arrives is what Jupiter's program enforces from the two arguments. */
export function readRoute(call: Extract<SolanaCall, { kind: 'JUPITER_SWAP' }>, wallet: string, ix: SolanaInstruction): { readonly quoted: bigint; readonly minimum: bigint } | null {
  const read = ix.programId === P.jupiter ? readAnchor(JUPITER_ROUTE_IDL, ix) : null, a = accountsOf(call, wallet);
  if (!read) return null;
  const fixed = [wallet, a.source, a.transit, call.inputMint, call.outputMint, P.token, P.token, a.destination, P.events, P.jupiter], { in_amount, quoted_out_amount: quoted, slippage_bps: bps, platform_fee_bps, positive_slippage_bps } = read.args;
  if (fixed.some((key, i) => ix.accounts[i]!.pubkey !== key) || ix.accounts.some(x => x.isSigner && x.pubkey !== wallet) || in_amount !== BigInt(call.amount) || typeof quoted !== 'bigint' || quoted < quotedFloor(call) || typeof bps !== 'bigint' || bps > BigInt(call.slippageBps)
    || platform_fee_bps !== 0n || positive_slippage_bps !== 0n) return null;
  return { quoted, minimum: (quoted * (10_000n - bps) + 9_999n) / 10_000n };
}
export type SolanaRead = { readonly units: bigint; readonly price: bigint; readonly opens: readonly string[]; readonly quoted: bigint | null; readonly minimum: bigint | null };
/** The whole transaction, read back from its instructions: exactly one run of this grant and nothing beside it, or null. What is signed is checked by this, and so is what came back signed. */
export function readRun(call: SolanaCall, wallet: string, list: readonly SolanaInstruction[]): SolanaRead | null {
  const a = accountsOf(call, wallet), rest = [...list], next = (is: (ix: SolanaInstruction) => boolean) => rest[0] && is(rest[0]) ? rest.shift()! : null, exact = (want: SolanaInstruction) => next(ix => ix.programId === want.programId && same(ix.data, [...want.data])
    && ix.accounts.length === want.accounts.length && want.accounts.every((m, i) => m.pubkey === ix.accounts[i]!.pubkey && m.isSigner === (ix.accounts[i]!.pubkey === wallet && m.isSigner)));
  const limit = next(ix => ix.programId === P.computeBudget && ix.data.length === 5 && ix.data[0] === 2 && !ix.accounts.length), bid = next(ix => ix.programId === P.computeBudget && ix.data.length === 9 && ix.data[0] === 3 && !ix.accounts.length);
  if (!limit) return null;
  const units = BigInt(new DataView(limit.data.buffer, limit.data.byteOffset).getUint32(1, true)), price = bid ? readU64(bid.data, 1) : 0n, amount = BigInt(call.amount), opens: string[] = [];
  if (units === 0n || price > MAX_UNIT_PRICE || units > BigInt(mostUnits(call))) return null;
  if (a.wrapped) { exact(unwrap(a.wrapped, wallet)); if (!exact(transferSol(wallet, a.wrapped, amount + TOKEN_ACCOUNT_RENT))) return null; }
  for (const o of a.open) { if (!exact(openAccount(wallet, o))) return null; opens.push(o.address); }
  let found: ReturnType<typeof readRoute> = null;
  if (call.kind === 'JUPITER_SWAP') { const ix = rest.shift(); found = ix ? readRoute(call, wallet, ix) : null; if (!found) return null; }
  else if (!exact(call.kind === 'SOL_TRANSFER' ? transferSol(wallet, call.recipient, amount) : transferToken(a.source!, call.mint, a.destination, wallet, amount, call.decimals))) return null;
  if (a.wrapped && !exact(unwrap(a.wrapped, wallet))) return null;
  return rest.length ? null : { units, price, opens, quoted: found?.quoted ?? null, minimum: found?.minimum ?? null };
}
/** The most a run can cost its wallet in lamports beside what it moves: the signature, the bid for its units, and the accounts it opens and leaves open. */
export const solanaFee = (run: Pick<SolanaRead, 'units' | 'price' | 'opens'>, wrapped: string | null): bigint => BigInt(SOLANA_MAINNET_TRANSFER.baseFeeLamports) + (run.units * run.price + 999_999n) / 1_000_000n + TOKEN_ACCOUNT_RENT * BigInt(run.opens.filter(o => o !== wrapped).length);

/** `raw` is `message` with one signature, the wallet's own over those bytes, and nothing else. */
export function exactlyMessage(raw: unknown, address: string, message: Uint8Array): { readonly raw: string; readonly hash: string } {
  try {
    const bytes = fromBase64(raw, 2_048), wire = parseTransaction(bytes), [signature] = wire.signatures;
    if (wire.signatures.length !== 1 || !signature || Buffer.compare(Buffer.from(wire.message), Buffer.from(message)) !== 0 || !verifyEd25519(signature, message, address)) throw new Error('MISMATCH');
    return { raw: toBase64(bytes), hash: base58Encode(signature) };
  } catch { throw new Error('AUTOMATION_WALLET_SIGNATURE_MISMATCH'); }
}
