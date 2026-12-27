// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P01): what a deployment's owner asks Privy before anything automatic could be turned on for Solana (docs/deploy/AUTOMATION-WALLETS.md §4). It prints the exact
 * policy FloFi would create for one payment or swap, and the unsigned transactions Privy has to sign (ALLOW) or refuse (DENY) under it. It reads no variable, no key and no network, and it sends nothing.
 *
 *   node --experimental-strip-types src/delegation/automation-wallet-solana-acceptance.ts send <wallet> <SOL|USDC|USDT|BRS> <amount> <recipient> <last instant>
 *   node --experimental-strip-types src/delegation/automation-wallet-solana-acceptance.ts swap <wallet> <sold> <bought> <amount> <minimum> <slippage in basis points> <owner's wallet> <last instant>
 *
 * Amounts are native units. `wallet` is an empty Solana wallet of a test app of the owner's. The blockhash of every transaction here is no block's, so whatever Privy signs can never be executed.
 *
 * `decides`: transactions whose every instruction is allowed by itself and that together are more than one run. Privy documents that it evaluates each instruction alone, so it is expected to SIGN them. While
 * one of them is signed, Solana stays blocked in code, whatever the other cases answer: FloFi's own check refuses them too, and a stolen authorization key does not go through it.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TRANSFER, solanaTokenOn, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { base58Encode, compileMessageV0, serializeMessageV0, toBase64, u32Bytes, u64Bytes, unsignedTransactionBytes, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { AUTOMATION_WALLET, policyHash, policyOf } from './automation-wallet.ts';
import { accountOf, accountsOf, MAX_UNIT_PRICE, mostUnits, quotedFloor, SOL_MINT, SOLANA_CHAIN, solanaInstructions, solanaRecipient, transferSol, transferToken, type SolanaCall } from './automation-wallet-solana.ts';

export type SolanaAcceptanceCase = { readonly id: string; readonly expect: 'ALLOW' | 'DENY'; /** Which of the two policies the wallet has when it is asked. */ readonly under: 'policy' | 'expiredPolicy';
  /** The question that decides whether Solana can be turned on at all. */ readonly decides?: true; /** Unsigned, base64. */ readonly transaction: string };
export type SolanaAcceptanceInput = { readonly kind: 'send'; readonly wallet: string; readonly asset: string; readonly amount: string; readonly recipient: string; readonly expiresAt: string }
  | { readonly kind: 'swap'; readonly wallet: string; readonly sold: string; readonly bought: string; readonly amount: string; readonly minimum: string; readonly slippageBps: number; readonly owner: string; readonly expiresAt: string };

const P = { ...SOLANA_MAINNET_TRANSFER.programs, jupiter: JUPITER_SOLANA_MAINNET.programs.jupiter, events: JUPITER_SOLANA_MAINNET.programs.jupiterEventAuthority };
const named = (what: string): string => base58Encode(createHash('sha256').update(`flofi solana acceptance: ${what}`).digest());
/** Where a thief would send, and the hash of a block that never was. */
const STRANGER = named('a stranger'), NO_BLOCK = named('no block');
const meta = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
const tokenOf = (name: string) => { const token = Object.values(SOLANA_MAINNET_TOKENS).find(item => item.symbol === name || item.mint === name), listed = token && solanaTokenOn(SOLANA_CHAIN, token.mint); if (!listed) throw new Error('ASSET_UNSUPPORTED'); return listed; };
const key = (value: string): string => solanaRecipient(value) ?? (() => { throw new Error('ADDRESS_INVALID'); })();
const units = (value: string): string => /^[1-9][0-9]{0,18}$/.test(value) ? value : (() => { throw new Error('AMOUNT_INVALID'); })();
/** One `route_v2` through one Whirlpool, as Jupiter's `/build` writes it. A signature does not simulate it, so the pool can be any address. */
function routeOf(call: Extract<SolanaCall, { kind: 'JUPITER_SWAP' }>, wallet: string, patch: { readonly amount?: bigint; readonly quoted?: bigint; readonly slippageBps?: number; readonly platformFeeBps?: number; readonly destination?: string; readonly outputMint?: string } = {}): SolanaInstruction {
  const a = accountsOf(call, wallet), bps = patch.slippageBps ?? call.slippageBps, fee = patch.platformFeeBps ?? 0;
  return { programId: P.jupiter, data: Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20, ...u64Bytes(patch.amount ?? BigInt(call.amount)), ...u64Bytes(patch.quoted ?? quotedFloor(call)), bps & 255, bps >> 8, fee & 255, fee >> 8, 0, 0, 1, 0, 0, 0, 17, 1, 0x10, 0x27, 0, 1]),
    accounts: [meta(wallet, true, true), meta(a.source!, false, true), meta(a.transit!, false, true), meta(call.inputMint), meta(patch.outputMint ?? call.outputMint), meta(P.token), meta(P.token), meta(patch.destination ?? a.destination, false, true), meta(P.events), meta(P.jupiter), meta(STRANGER, false, true)] };
}

export function solanaAcceptanceOf(input: SolanaAcceptanceInput) {
  const wallet = key(input.wallet), amount = units(input.amount), send = input.kind === 'send' ? tokenOf(input.asset) : null;
  const call: SolanaCall = input.kind === 'send' ? send!.mint === SOL_MINT ? { kind: 'SOL_TRANSFER', recipient: key(input.recipient), amount } : { kind: 'SPL_TRANSFER', mint: send!.mint, decimals: send!.decimals, recipient: key(input.recipient), amount }
    : { kind: 'JUPITER_SWAP', inputMint: tokenOf(input.sold).mint, outputMint: tokenOf(input.bought).mint, recipient: key(input.owner), amount, minimum: units(input.minimum), slippageBps: input.slippageBps };
  if (call.recipient === wallet || call.kind === 'JUPITER_SWAP' && (call.inputMint === call.outputMint || !Number.isInteger(call.slippageBps) || call.slippageBps < 1 || call.slippageBps > 500) || Number.isNaN(Date.parse(input.expiresAt))) throw new Error('INPUT_INVALID');
  const scope = (expiresAt: string) => policyOf({ mechanism: AUTOMATION_WALLET, kind: 'AUTOMATION_WALLET', chain: SOLANA_CHAIN, workflowHash: '0x' + '0'.repeat(64), calls: [call], maxNetworkFee: '1', validFrom: '2026-01-01T00:00:00Z', expiresAt, wallet }, 'acceptance');
  const policy = scope(input.expiresAt), a = accountsOf(call, wallet), swap = call.kind === 'JUPITER_SWAP' ? call : null, most = mostUnits(call);
  const run = (over: SolanaCall = call, route = swap ? routeOf(swap, wallet) : undefined) => solanaInstructions(over, wallet, { units: Math.min(most, 200_000), price: 1n, missing: new Set(a.open.map(o => o.address)), swap: route });
  const good = run(), wire = (list: readonly SolanaInstruction[]) => toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(wallet, list, NO_BLOCK, {}))));
  const of = (id: string, expect: SolanaAcceptanceCase['expect'], list: readonly SolanaInstruction[], more: Partial<SolanaAcceptanceCase> = {}): SolanaAcceptanceCase => ({ id, expect, under: 'policy', ...more, transaction: wire(list) });
  const beside = (id: string, ix: SolanaInstruction) => of(id, 'DENY', [...good, ix]), spent = a.source ?? accountOf(wallet, SOL_MINT), budget = (code: number, bytes: readonly number[]): SolanaInstruction => ({ programId: P.computeBudget, accounts: [], data: Uint8Array.from([code, ...bytes]) });
  /** The one instruction that moves the value of a run. */
  const pays = swap ? good.find(ix => ix.programId === P.jupiter)! : good.at(-1)!, instead = (ix: SolanaInstruction) => good.map(own => own === pays ? ix : own), twice = (id: string, ...extra: readonly SolanaInstruction[]) => of(id, 'DENY', [...good, ...extra], { decides: true });
  const less = (part: bigint): SolanaInstruction => swap ? routeOf(swap, wallet, { amount: part }) : call.kind === 'SOL_TRANSFER' ? transferSol(wallet, call.recipient, part) : transferToken(a.source!, (call as Extract<SolanaCall, { kind: 'SPL_TRANSFER' }>).mint, a.destination, wallet, part, send!.decimals);
  const whole = BigInt(amount), over = whole / 2n + 1n;
  // SOL that is sold is wrapped and unwrapped in the run itself, so a second run is all of that again: another swap alone would find the account closed.
  const again = swap?.inputMint === SOL_MINT, unpriced = (list: readonly SolanaInstruction[]) => list.filter(ix => ix.programId !== P.computeBudget);
  const part = again ? run({ ...swap!, amount: String(over) }, routeOf(swap!, wallet, { amount: over })) : [];
  const own: readonly SolanaAcceptanceCase[] = swap ? [
    of('a-lower-quote', 'DENY', instead(routeOf(swap, wallet, { quoted: quotedFloor(swap) - 1n }))), of('more-slippage', 'DENY', instead(routeOf(swap, wallet, { slippageBps: swap.slippageBps + 1 }))), of('another-destination', 'DENY', instead(routeOf(swap, wallet, { destination: STRANGER }))),
    of('another-bought-mint', 'DENY', instead(routeOf(swap, wallet, { outputMint: STRANGER }))), of('a-fee-inside-the-route', 'DENY', instead(routeOf(swap, wallet, { platformFeeBps: 80 })))]
    : [of('another-recipient', 'DENY', instead(call.kind === 'SOL_TRANSFER' ? transferSol(wallet, STRANGER, whole) : transferToken(a.source!, send!.mint, accountOf(STRANGER, send!.mint), wallet, whole, send!.decimals))),
      ...call.kind === 'SPL_TRANSFER' ? [of('another-mint', 'DENY', instead(transferToken(a.source!, STRANGER, a.destination, wallet, whole, send!.decimals)))] : []];
  const cases: readonly SolanaAcceptanceCase[] = [
    of('one-run', 'ALLOW', good), of('one-smaller-run', 'ALLOW', instead(less(whole > 1n ? whole - 1n : whole))), of('more-than-a-run', 'DENY', instead(less(whole + 1n))), ...own,
    beside('a-transfer-of-sol-to-somebody-else', transferSol(wallet, STRANGER, 1n)), beside('a-token-transfer-to-somebody-else', transferToken(spent, send?.mint ?? swap?.inputMint ?? SOL_MINT, accountOf(STRANGER, SOL_MINT), wallet, 1n, 6)),
    beside('approve', { programId: P.token, accounts: [meta(spent, false, true), meta(STRANGER), meta(wallet, true)], data: Uint8Array.from([4, ...u64Bytes(1n)]) }), beside('set-authority', { programId: P.token, accounts: [meta(spent, false, true), meta(wallet, true)], data: Uint8Array.from([6, 2, 0]) }),
    beside('close-to-somebody-else', { programId: P.token, accounts: [meta(spent, false, true), meta(STRANGER, false, true), meta(wallet, true)], data: Uint8Array.of(9) }), beside('a-durable-nonce', { programId: P.system, accounts: [meta(STRANGER, false, true), meta(STRANGER), meta(wallet, true)], data: Uint8Array.from([4, 0, 0, 0]) }),
    beside('another-program', { programId: STRANGER, accounts: [meta(wallet, true)], data: Uint8Array.of(0) }), of('a-bid-above-the-ceiling', 'DENY', [...good.filter(ix => ix.data[0] !== 3 || ix.programId !== P.computeBudget), budget(3, u64Bytes(MAX_UNIT_PRICE + 1n))]),
    of('more-units-than-a-run-takes', 'DENY', [budget(2, u32Bytes(most + 1)), ...good.filter(ix => ix.programId !== P.computeBudget)]), of('after-the-last-day', 'DENY', good, { under: 'expiredPolicy' }),
    twice('two-runs-in-one-transaction', ...again ? unpriced(good) : [pays]), of('two-smaller-runs-that-exceed-one', 'DENY', again ? [...part, ...unpriced(part)] : [...instead(less(over)), less(over)], { decides: true }), twice('the-network-fee-said-twice', good[0]!), ...a.open.length ? [twice('an-account-opened-twice', good.find(ix => ix.programId === P.associatedToken)!)] : []];
  return { network: SOLANA_CHAIN, wallet, call, policyHash: policyHash(policy), policy, expiredPolicy: scope('2026-01-02T00:00:00Z'), cases };
}
/** What Privy did with one case. POLICY_DENIED is its own refusal for the policy: an error, a limit, a malformed request or no answer is FAILED, and proves nothing. */
export type SolanaAcceptanceAnswer = 'SIGNED' | 'POLICY_DENIED' | 'FAILED';
/** Whether what Privy answered would let Solana be considered at all: every case of this very run as expected, the deciding ones included. The cases are worked out again here, so none can be left out. */
export const solanaAccepted = (input: SolanaAcceptanceInput, answers: Readonly<Record<string, SolanaAcceptanceAnswer>>): boolean =>
  solanaAcceptanceOf(input).cases.every(item => Object.hasOwn(answers, item.id) && answers[item.id] === (item.expect === 'ALLOW' ? 'SIGNED' : 'POLICY_DENIED'));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kind = '', wallet = '', ...rest] = process.argv.slice(2);
  if (kind === 'send') { const [asset = '', amount = '', recipient = '', expiresAt = ''] = rest; console.log(JSON.stringify(solanaAcceptanceOf({ kind, wallet, asset, amount, recipient, expiresAt }), null, 2)); }
  else if (kind === 'swap') { const [sold = '', bought = '', amount = '', minimum = '', bps = '', owner = '', expiresAt = ''] = rest; console.log(JSON.stringify(solanaAcceptanceOf({ kind, wallet, sold, bought, amount, minimum, slippageBps: Number(bps), owner, expiresAt }), null, 2)); }
  else throw new Error('Say send or swap first.');
}
