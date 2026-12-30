// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-POLISH-001 (P07, ADR-0013 option A2, NOT approved and used by nothing in the product): what a deployment's owner asks Privy before reserved Solana runs could be considered.
 *
 * Each scheduled payment waits in its own token account of the owner's MAIN wallet, which delegates exactly one run of it to the automation wallet. The token program holds the amount of a run, once, also
 * in an account that was refilled, and the owner revokes it on chain. Privy's policy holds what the chain does not: which account, to whom, which token and program, and one open window at a time.
 * It prints that policy and unsigned transactions with the expected answer. It reads no variable, no key and no network, and it sends nothing; the blockhash is no block's, so nothing signed can be executed.
 *
 *   node --experimental-strip-types src/delegation/automation-wallet-solana-reserved-acceptance.ts <automation wallet> <owner's main wallet> <SOL|USDC|USDT|BRS> <amount of a run> <recipient> <now, ISO>
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER, solanaTokenOn } from '@defi-workflow-engine/action-registry';
import { base58Encode, compileMessageV0, publicKeyBytes, serializeMessageV0, toBase64, u32Bytes, u64Bytes, unsignedTransactionBytes, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { accountOf, MAX_UNIT_PRICE, NETWORK_FEE_IDL, OPEN_ACCOUNT_IDL, openAccount, SOL_MINT, SOLANA_CHAIN, solanaRecipient, transferSol, transferToken, type SolanaCondition } from './automation-wallet-solana.ts';
import type { AutomationWalletPolicy, PolicyCondition } from './automation-wallet.ts';

const P = SOLANA_MAINNET_TRANSFER.programs, MINUTE = 60;
/** One scheduled payment: its own account, and when it may be signed (`from` included, `until` not). */
export type ReservedRun = { readonly account: string; readonly from: number; readonly until: number };
export type ReservedPlan = { readonly wallet: string; readonly mint: string; readonly decimals: number; readonly amount: string; readonly recipient: string; readonly runs: readonly ReservedRun[] };
export type ReservedInput = { readonly wallet: string; readonly owner: string; readonly asset: string; readonly amount: string; readonly recipient: string; readonly now: string };
/** Who has to refuse it: Privy before signing, or the token program, which undoes the whole transaction. `CHAIN`: Privy is expected to sign it, since each instruction is allowed alone. */
export type ReservedCase = { readonly id: string; readonly expect: 'ALLOW' | 'DENY' | 'CHAIN'; readonly transaction: string };

const named = (what: string): string => base58Encode(createHash('sha256').update(`flofi reserved runs: ${what}`).digest());
const key = (value: string): string => solanaRecipient(value) ?? (() => { throw new Error('ADDRESS_INVALID'); })();
/** `createAccountWithSeed`: an address of the main wallet's own, which needs no other key to be opened. */
export const reservedAccount = (owner: string, plan: string, run: number): string =>
  base58Encode(createHash('sha256').update(publicKeyBytes(owner)).update(`${plan}-${run}`).update(publicKeyBytes(P.token)).digest());

/**
 * One rule per run, the two network-fee instructions, and `CreateIdempotent` of the paid account alone: in a run it proves that the recipient still owns that account (ADR-0012), which its address does not.
 * Windows that overlap are refused: at any moment at most one run can be signed.
 */
export function reservedPolicy(plan: ReservedPlan): AutomationWalletPolicy {
  const { runs } = plan;
  if (!runs.length || new Set(runs.map(run => run.account)).size !== runs.length || runs.some((run, i) => !Number.isSafeInteger(run.from) || !Number.isSafeInteger(run.until) || run.until <= run.from || i > 0 && run.from < runs[i - 1]!.until)) throw new Error('RESERVED_WINDOWS_INVALID');
  const at = (operator: 'gte' | 'lt', value: number): PolicyCondition => ({ field_source: 'system', field: 'current_unix_timestamp', operator, value: String(value) });
  const token = (field: string, operator: 'eq' | 'lte', value: string): SolanaCondition => ({ field_source: 'solana_token_program_instruction', field: `TransferChecked.${field}`, operator, value });
  const bid = (name: string, field: string, value: string) => ({ name, conditions: [{ field_source: 'solana_program_instruction' as const, field: 'programId', operator: 'eq' as const, value: P.computeBudget }, { field_source: 'solana_instruction_data' as const, field, operator: 'lte' as const, value, idl: NETWORK_FEE_IDL }] });
  const rule = (name: string, conditions: readonly (PolicyCondition | SolanaCondition)[]) => ({ name, method: 'signTransaction' as const, action: 'ALLOW' as const, conditions });
  const whole = [at('gte', runs[0]!.from), at('lt', runs.at(-1)!.until)];
  return { version: '1.0', chain_type: 'solana', name: 'FloFi reserved runs', rules: [
    ...[bid('Network fee units', 'set_compute_unit_limit.args.units', String(SOLANA_MAINNET_TRANSFER.maximumComputeUnits)), bid('Network fee price', 'set_compute_unit_price.args.micro_lamports', MAX_UNIT_PRICE.toString())].map(item => rule(item.name, [...item.conditions, ...whole])),
    rule('Token account', [{ field_source: 'solana_program_instruction', field: 'programId', operator: 'eq', value: P.associatedToken }, { field_source: 'solana_instruction_data', field: 'create_idempotent.accounts.associated_token_account', operator: 'eq', value: accountOf(plan.recipient, plan.mint), idl: OPEN_ACCOUNT_IDL }, ...whole]),
    ...runs.map((run, i) => rule(`Run ${i + 1}`, [token('source', 'eq', run.account), token('mint', 'eq', plan.mint), token('destination', 'eq', accountOf(plan.recipient, plan.mint)), token('authority', 'eq', plan.wallet), token('amount', 'lte', plan.amount), at('gte', run.from), at('lt', run.until)]))] };
}

/** The policy of four runs — one past, one open now, two to come — and what to ask of it. */
export function reservedAcceptanceOf(input: ReservedInput) {
  const wallet = key(input.wallet), owner = key(input.owner), recipient = key(input.recipient), now = Math.floor(Date.parse(input.now) / 1_000), token = Object.values(SOLANA_MAINNET_TOKENS).find(item => item.symbol === input.asset), listed = input.asset === 'SOL' ? { mint: SOL_MINT, decimals: 9 } : token && solanaTokenOn(SOLANA_CHAIN, token.mint);
  if (!listed) throw new Error('ASSET_UNSUPPORTED');
  if (!/^[1-9][0-9]{0,18}$/.test(input.amount) || Number.isNaN(now) || new Set([wallet, owner, recipient]).size !== 3) throw new Error('INPUT_INVALID');
  const { mint, decimals } = listed, amount = BigInt(input.amount), to = accountOf(recipient, mint), stranger = named('a stranger');
  const account = (run: number) => reservedAccount(owner, 'flofi-acceptance', run), plan: ReservedPlan = { wallet, mint, decimals, amount: input.amount, recipient, runs: [-2, -1, 1, 3].map((start, i) => ({ account: account(i), from: now + (i === 1 ? -30 : start * 30) * MINUTE, until: now + (i === 0 ? -31 : i === 1 ? 30 : (start + 2) * 30) * MINUTE })) };
  const budget = (code: number, bytes: readonly number[]): SolanaInstruction => ({ programId: P.computeBudget, accounts: [], data: Uint8Array.from([code, ...bytes]) }), fees = [budget(2, u32Bytes(60_000)), budget(3, u64Bytes(1n))];
  const pay = (run: number, patch: { readonly amount?: bigint; readonly to?: string; readonly mint?: string; readonly from?: string; readonly authority?: string } = {}) => transferToken(patch.from ?? account(run), patch.mint ?? mint, patch.to ?? to, patch.authority ?? wallet, patch.amount ?? amount, decimals);
  const of = (id: string, expect: ReservedCase['expect'], ...list: readonly SolanaInstruction[]): ReservedCase => ({ id, expect, transaction: toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(wallet, [...fees, ...list], named('no block'), {})))) });
  const meta = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable }), own = (code: number, accounts: readonly ReturnType<typeof meta>[], data: readonly number[] = []): SolanaInstruction => ({ programId: P.token, accounts: [...accounts], data: Uint8Array.from([code, ...data]) }), reserved = meta(account(1), false, true);
  const cases: readonly ReservedCase[] = [
    of('the-run-that-is-due', 'ALLOW', openAccount(wallet, { address: to, owner: recipient, mint }), pay(1)),
    // ADR-0012: a run always proves that the paid account is still the recipient's. A policy about one instruction cannot ask for another one beside it.
    of('the-due-run-without-its-ownership-proof', 'DENY', pay(1)),
    // Each instruction is allowed alone, so Privy signs these and the token program undoes them whole: the account delegates one run and no more.
    of('two-payments-of-the-due-run', 'CHAIN', pay(1), pay(1)), of('two-parts-that-exceed-the-due-run', 'CHAIN', pay(1, { amount: amount / 2n + 1n }), pay(1, { amount: amount / 2n + 1n })),
    of('more-than-a-run', 'DENY', pay(1, { amount: amount + 1n })), of('a-run-whose-window-ended', 'DENY', pay(0)), of('a-run-before-its-window', 'DENY', pay(2)),
    of('the-due-run-beside-the-next', 'DENY', pay(1), pay(2)), of('the-due-run-beside-a-past-one', 'DENY', pay(0), pay(1)),
    of('another-recipient', 'DENY', pay(1, { to: accountOf(stranger, mint) })), of('another-token', 'DENY', pay(1, { mint: stranger })), of('an-account-that-is-no-run', 'DENY', pay(1, { from: accountOf(owner, mint) })), of('another-authority', 'DENY', pay(1, { authority: stranger })),
    of('another-program', 'DENY', { programId: stranger, accounts: [meta(wallet, true)], data: Uint8Array.of(0) }), of('sol-to-somebody-else', 'DENY', pay(1), transferSol(wallet, stranger, 1n)), of('sol-to-the-recipient', 'DENY', pay(1), transferSol(wallet, recipient, 1n)),
    of('approve-somebody-else', 'DENY', own(4, [reserved, meta(stranger), meta(wallet, true)], u64Bytes(1n))), of('another-owner-of-the-account', 'DENY', own(6, [reserved, meta(wallet, true)], [2, 1, ...publicKeyBytes(stranger)])),
    of('close-to-the-recipient', 'DENY', own(9, [reserved, meta(recipient, false, true), meta(wallet, true)])), of('close-beside-the-run', 'DENY', pay(1), own(9, [reserved, meta(recipient, false, true), meta(wallet, true)])),
    // The token program lets a delegate do these up to the amount delegated: only Privy refuses them.
    of('a-plain-transfer-to-somebody-else', 'DENY', own(3, [reserved, meta(accountOf(stranger, mint), false, true), meta(wallet, true)], u64Bytes(amount))),
    of('burn-the-run', 'DENY', own(8, [reserved, meta(mint, false, true), meta(wallet, true)], u64Bytes(amount))), of('burn-the-run-checked', 'DENY', own(15, [reserved, meta(mint, false, true), meta(wallet, true)], [...u64Bytes(amount), decimals])),
    // Kept to be sent after its window, or paid from the SOL the automation wallet has for network fees.
    of('a-durable-nonce', 'DENY', { programId: P.system, accounts: [meta(stranger, false, true), meta(named('recent blockhashes')), meta(wallet, true)], data: Uint8Array.from([4, 0, 0, 0]) }, pay(1)),
    of('open-an-account', 'DENY', pay(1), openAccount(wallet, { address: accountOf(stranger, mint), owner: stranger, mint })),
    of('a-bid-above-the-ceiling', 'DENY', budget(3, u64Bytes(MAX_UNIT_PRICE + 1n)), pay(1)), of('more-units-than-a-run-takes', 'DENY', budget(2, u32Bytes(SOLANA_MAINNET_TRANSFER.maximumComputeUnits + 1)), pay(1))];
  return { network: SOLANA_CHAIN, plan, policy: reservedPolicy(plan), cases };
}
/** What Privy did with one case. An error, a limit, a malformed request or no answer is FAILED: it proves nothing. */
export type ReservedAnswer = 'SIGNED' | 'POLICY_DENIED' | 'FAILED';
/** Whether every case that Privy has to answer was answered as it has to be. What the token program refuses (`CHAIN`) is proved apart, and may be signed or denied here, never left out. */
export const reservedAccepted = (input: ReservedInput, answers: Readonly<Record<string, ReservedAnswer>>): boolean => reservedAcceptanceOf(input).cases.every(({ id, expect }) => {
  const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
  return expect === 'ALLOW' ? answer === 'SIGNED' : expect === 'DENY' ? answer === 'POLICY_DENIED' : answer === 'SIGNED' || answer === 'POLICY_DENIED';
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [wallet = '', owner = '', asset = '', amount = '', recipient = '', now = ''] = process.argv.slice(2);
  console.log(JSON.stringify(reservedAcceptanceOf({ wallet, owner, asset, amount, recipient, now }), null, 2));
}
