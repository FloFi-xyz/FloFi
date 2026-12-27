// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012, Solana): what an automation wallet on Solana holds, and the way back to its owner. FloFi writes the transaction, the owner signs it in
 * Privy's own screen, and FloFi sends it only if every instruction ends in the owner's wallet: it cannot be made to carry anything else.
 */
import { SOLANA_MAINNET_TRANSFER, solanaTokenOn } from '@defi-workflow-engine/action-registry';
import { base58Encode, compileMessageV0, decodeRpcAccount, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, readU64, rpcContextValue, serializeMessageV0, setComputeUnitLimit, setComputeUnitPrice, solanaAddress, solanaRpcU64, toBase64, unsignedTransactionBytes, verifyEd25519, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import type { AutomationWalletScope } from './automation-wallet.ts';
import { accountOf, accountsOf, heldIn, isOpen, isSolanaCall, openAccount, SOL_MINT, SOLANA_CHAIN, solanaFee, transferSol, transferToken, type SolanaCall } from './automation-wallet-solana.ts';

type Rpc = (method: string, params: readonly unknown[]) => Promise<unknown>;
const P = SOLANA_MAINNET_TRANSFER.programs, UNITS = 100_000, PRICE = SOLANA_MAINNET_TRANSFER.computeUnitPriceMicroLamports;
const fail = (code: string): never => { throw new Error(code); };
const account = async (rpc: Rpc, address: string) => decodeRpcAccount(((await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }])) as { value?: unknown } | null)?.value ?? null);
/** What it holds of a token (null: none is asked for) and in SOL. */
export async function solanaHoldings(rpc: Rpc, wallet: string, mint: string | null): Promise<readonly [bigint, bigint]> {
  const [token, sol] = await Promise.all([mint ? account(rpc, accountOf(wallet, mint)).then(a => heldIn(a, wallet, mint)) : 0n, rpc('getBalance', [wallet, { commitment: 'confirmed' }])]);
  return [token, solanaRpcU64((sol as { value?: unknown } | null)?.value)];
}
/** About what a run sets aside: the units it usually takes at the bid of now, with room for a dearer moment in a swap, and the accounts its first run may have to open. */
export const usualSolanaFee = (call: SolanaCall, bid = 0n): bigint => solanaFee({ units: call.kind === 'JUPITER_SWAP' ? 450_000n : 60_000n, price: bid > BigInt(PRICE) ? bid : BigInt(PRICE), opens: accountsOf(call, call.recipient).open.map(o => o.address) }, accountsOf(call, call.recipient).wrapped);

const callOf = (scope: AutomationWalletScope): SolanaCall => { const [call] = scope.calls; return call && isSolanaCall(call) ? call : fail('CREDENTIAL_SCOPE_INVALID'); };
const spentMint = (call: SolanaCall): string => call.kind === 'JUPITER_SWAP' ? call.inputMint : call.kind === 'SPL_TRANSFER' ? call.mint : SOL_MINT;
const close = (at: string, wallet: string): SolanaInstruction => ({ programId: P.token, accounts: [{ pubkey: at, isSigner: false, isWritable: true }, { pubkey: wallet, isSigner: false, isWritable: true }, { pubkey: wallet, isSigner: true, isWritable: false }], data: Uint8Array.of(9) });
/** The whole balance of the token, or of SOL. Empty token accounts are closed on the way, so what they set aside comes back too. */
export async function prepareSolanaReturn(rpc: Rpc, wallet: string, owner: string, scope: AutomationWalletScope, asset: 'TOKEN' | 'NATIVE'): Promise<{ readonly transaction: string; readonly amount: bigint }> {
  const call = callOf(scope), mint = spentMint(call), from = accountOf(wallet, mint), [, sol] = await solanaHoldings(rpc, wallet, null), list: SolanaInstruction[] = [setComputeUnitLimit(UNITS), ...setComputeUnitPrice(PRICE)], fee = (opens: readonly string[]) => solanaFee({ units: BigInt(UNITS), price: BigInt(PRICE), opens }, null);
  let amount: bigint;
  if (asset === 'TOKEN') {
    const [held, home] = await Promise.all([account(rpc, from).then(a => heldIn(a, wallet, mint)), account(rpc, accountOf(owner, mint)).then(isOpen)]), to = { address: accountOf(owner, mint), owner, mint };
    if (held <= 0n) fail('AUTOMATION_WALLET_EMPTY');
    if (sol < fee(home ? [] : [to.address])) fail('AUTOMATION_WALLET_FEE_LOW');
    amount = held;
    // Also when it is there: this instruction fails if that account is no longer the owner's, and then nothing leaves.
    list.push(openAccount(wallet, to), transferToken(from, mint, to.address, wallet, held, decimalsOf(call)), close(from, wallet));
  } else {
    const transit = accountsOf(call, wallet).transit, passed = transit ? await account(rpc, transit) : null, empty = transit && passed && isOpen(passed) && heldIn(passed, wallet, (call as Extract<SolanaCall, { kind: 'JUPITER_SWAP' }>).outputMint) === 0n ? passed.lamports : 0n;
    amount = sol + empty - fee([]);
    if (sol <= 0n) fail('AUTOMATION_WALLET_EMPTY');
    if (amount <= 0n || sol < fee([])) fail('AUTOMATION_WALLET_FEE_LOW');
    list.push(...empty ? [close(transit!, wallet)] : [], transferSol(wallet, owner, amount));
  }
  const latest = rpcContextValue(await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]));
  return { amount, transaction: toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(wallet, list, solanaAddress(latest.blockhash), {})))) };
}
const decimalsOf = (call: SolanaCall): number => solanaTokenOn(SOLANA_CHAIN, spentMint(call))?.decimals ?? fail('CREDENTIAL_SCOPE_INVALID');
/** A signed return, or null when any part of it goes anywhere but the owner's own wallet. */
export function readSolanaReturn(raw: unknown, wallet: string, owner: string, scope: AutomationWalletScope): { readonly raw: string; readonly signature: string } | null {
  try {
    const bytes = fromBase64(raw, 2_048), wire = parseTransaction(bytes), [signature] = wire.signatures, message = parseMessageV0(wire.message), call = callOf(scope), mint = spentMint(call), a = accountsOf(call, wallet), mine = [accountOf(wallet, mint), ...a.transit ? [a.transit] : []];
    if (wire.signatures.length !== 1 || !signature || !verifyEd25519(signature, wire.message, wallet) || message.header[0] !== 1 || message.staticKeys[0] !== wallet || message.lookups.length) return null;
    const key = (ix: SolanaInstruction, i: number) => ix.accounts[i]?.pubkey, list = decompileMessageV0(message, {});
    const fits = (ix: SolanaInstruction): boolean => ix.programId === P.computeBudget ? ix.data[0] === 2 && ix.data.length === 5 || ix.data[0] === 3 && ix.data.length === 9 && readU64(ix.data, 1) <= BigInt(PRICE) * 10n
      : ix.programId === P.associatedToken ? ix.data.length === 1 && ix.data[0] === 1 && key(ix, 1) === accountOf(owner, mint) && key(ix, 2) === owner
        : ix.programId === P.token ? ix.data[0] === 12 && ix.data.length === 10 ? key(ix, 0) === mine[0] && key(ix, 1) === mint && key(ix, 2) === accountOf(owner, mint) && key(ix, 3) === wallet : ix.data[0] === 9 && ix.data.length === 1 && mine.includes(key(ix, 0) ?? '') && key(ix, 1) === wallet && key(ix, 2) === wallet
          : ix.programId === P.system && ix.data.length === 12 && ix.data[0] === 2 && !ix.data[1] && !ix.data[2] && !ix.data[3] && key(ix, 0) === wallet && key(ix, 1) === owner;
    // A token goes to the owner's account only right behind the instruction that fails if the account is not the owner's any more.
    const paid = list.findIndex(ix => ix.programId === P.token && ix.data[0] === 12), proved = paid < 0 || list.slice(0, paid).some(ix => ix.programId === P.associatedToken);
    return list.every(fits) && proved && list.some(ix => ix.programId === P.system || ix.programId === P.token && ix.data[0] === 12) ? { raw: toBase64(bytes), signature: base58Encode(signature) } : null;
  } catch { return null; }
}
