// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012, Solana): how one run leaves an automation wallet on Solana. The same six moves as on the other networks (`automation-wallet-driver.ts`), with
 * one transaction that carries everything: it happens whole or not at all, and its wallet is the only signer, the payer of the fee and the source of the funds.
 *
 *   simulate    cluster, wallet, balances, mints and accounts read now; for a swap a fresh route; then the node runs the exact bytes and what would arrive is checked, not assumed
 *   authorize   the bytes are read back, instruction by instruction, and are one run of this grant and nothing beside it (`readRun`)
 *   sign        Privy signs under the policy; the answer is compared with what was asked
 *   broadcast   the stored bytes, only while the owner still lets it run and the node still accepts them. A Solana transaction dies with its blockhash, in about a minute, so one that could not be
 *               sent is over by itself: it needs nothing from its owner
 *   reconcile   the finalized transaction's own balances: what left this wallet and what arrived where it was for
 */
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { assertSolanaTransferRecipientAccount, compileMessageV0, decompileMessageV0, fromBase64, parseMessageV0, readSolanaAccounts, rpcContextValue, serializeMessageV0, sha256Hex, simulateSolanaMessage, solanaAddress, solanaRpcU64, toBase64, verifyLookupTables, verifySolanaCluster, type LookupTables, type RawSolanaAccount, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { assertExecutionEnabled } from '../server/execution-guard.ts';
import { AUTOMATION_WALLET, isSolana, targetOf, type AutomationWalletNeed } from './automation-wallet.ts';
import { enrollmentOf } from './automation-wallet-adapter.ts';
import { askRoute } from './automation-wallet-jupiter.ts';
import { accountsOf, exactlyMessage, heldIn, isOpen, isSolanaCall, keptBack, mostUnits, pinned, readRun, SOL_MINT, solanaFee, solanaInstructions, type SolanaCall } from './automation-wallet-solana.ts';
import type { Reconciled, StepContext, StepDriver } from './drivers.ts';
import type { StepPlan } from './policy.ts';
import { assetKey } from './steps.ts';

const fail = (code: string): never => { throw new Error(code); };
const SYSTEM = SOLANA_MAINNET_TRANSFER.programs.system, TOKEN = SOLANA_MAINNET_TRANSFER.programs.token;
type Prepared = { readonly message: string; readonly tables: LookupTables; readonly lastValidBlockHeight: number };
type Submission = Prepared & { readonly txs: readonly { readonly raw: string; readonly hash: string; readonly method: string }[] };
const needOf = (ctx: Pick<StepContext, 'binding'>): { readonly need: AutomationWalletNeed; readonly call: SolanaCall } => { const { need } = ctx.binding, call = need.kind === 'AUTOMATION_WALLET_CALLS' ? need.calls[0] : undefined; return need.kind === 'AUTOMATION_WALLET_CALLS' && need.calls.length === 1 && call && isSolanaCall(call) ? { need, call } : fail('DRIVER_STEP_MISMATCH'); };
/** A node that did not answer says nothing about the run. What it says about the run is a code of its own. */
const reader = (ctx: Pick<StepContext, 'transport'>): SolanaRpc => (method, params) => ctx.transport.rpc(method, params).then(answer => answer === undefined ? fail('DELEGATION_RPC_UNAVAILABLE') : answer).catch((cause: unknown) => { throw cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause : new Error('DELEGATION_RPC_UNAVAILABLE', { cause }); });
const lamports = (a: RawSolanaAccount) => a?.lamports ?? 0n;
/** The tables with only the entries the message uses. A whole one is up to 256 addresses, and what is stored of a run has a size; a place left empty is read as no address at all. */
const usedOf = (message: Uint8Array, tables: LookupTables): LookupTables => Object.fromEntries(parseMessageV0(message).lookups.map(l => { const used = new Set([...l.writable, ...l.readonly]), last = Math.max(...used); return [l.table, (tables[l.table] ?? []).slice(0, last + 1).map((entry, i) => used.has(i) ? entry : '')]; }));
/** The node's answer about the message it was given. A blockhash it has not seen yet is about the node, not about the run. */
const refused = (cause: unknown): never => { if (!(cause instanceof Error) || cause.message !== 'AUTOMATION_WALLET_SIMULATION_FAILED') throw cause; return fail((cause.cause as { err?: unknown } | undefined)?.err === 'BlockhashNotFound' ? 'DELEGATION_RPC_UNAVAILABLE' : 'SIMULATION_REVERTED'); };
const runOf = (call: SolanaCall, wallet: string, p: Prepared) => {
  const message = parseMessageV0(fromBase64(p.message));
  // One signer, which is the payer: the wallet. A second one, or another payer, is another transaction.
  return message.header[0] === 1 && message.staticKeys[0] === wallet ? readRun(call, wallet, decompileMessageV0(message, p.tables)) : null;
};
type Landed = { readonly err: unknown; readonly confirmationStatus?: string } | null;
/** What a node knows of a signature, and the slot it knew it at. */
async function statusOf(rpc: SolanaRpc, signature: string): Promise<{ readonly slot: number; readonly found: Landed }> {
  const answer = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]) as { context?: { slot?: unknown }; value?: unknown[] } | null;
  return Array.isArray(answer?.value) && answer.value.length === 1 ? { slot: Number.isSafeInteger(answer.context?.slot) ? answer.context!.slot as number : -1, found: answer.value[0] as Landed } : fail('DELEGATION_RPC_UNAVAILABLE');
}
const landed = async (rpc: SolanaRpc, signature: string): Promise<Landed> => (await statusOf(rpc, signature)).found;
const height = async (rpc: SolanaRpc): Promise<number> => { const n = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]); return Number.isSafeInteger(n) ? n as number : fail('DELEGATION_RPC_UNAVAILABLE'); };
/** A finalized slot and the height of its block, from one answer: two answers can be of two nodes. */
async function finality(rpc: SolanaRpc): Promise<{ readonly slot: number; readonly height: number }> {
  const e = await rpc('getEpochInfo', [{ commitment: 'finalized' }]) as { absoluteSlot?: unknown; blockHeight?: unknown } | null;
  return Number.isSafeInteger(e?.absoluteSlot) && Number.isSafeInteger(e?.blockHeight) ? { slot: e!.absoluteSlot as number, height: e!.blockHeight as number } : fail('DELEGATION_RPC_UNAVAILABLE');
}

/** Everything one run needs, read and simulated now. */
async function prepareRun(ctx: StepContext): ReturnType<StepDriver['simulate']> {
  const { need, call } = needOf(ctx), rpc = reader(ctx), chain = ctx.step.chain, wallet = ctx.binding.walletAddress, now = ctx.now(), a = accountsOf(call, wallet), amount = BigInt(call.amount), key = assetKey({ chain, address: need.asset });
  await verifySolanaCluster(rpc, JUPITER_SOLANA_MAINNET.genesisHash);
  const token = a.source !== null && a.wrapped === null, mints = [...new Set(a.open.map(o => o.mint).filter(mint => mint !== SOL_MINT))], accounts = [...new Set([...a.open.map(o => o.address), ...a.source ? [a.source] : [], a.destination, call.recipient])];
  const [own, ...read] = (await readSolanaAccounts(rpc, [wallet, ...accounts, ...mints])).accounts, at = new Map(accounts.map((address, i) => [address, read[i] ?? null])), exists = (address: string) => isOpen(at.get(address) ?? null);
  if (own && (own.owner !== SYSTEM || own.data.length)) fail('AUTOMATION_WALLET_CODE_PRESENT');
  // Who is paid is a wallet. A token account or a program at that address could keep what it gets for good.
  assertSolanaTransferRecipientAccount(SOLANA_MAINNET_TRANSFER, at.get(call.recipient) ?? null);
  // The classic token program, with the decimals the amounts were written in. Nothing is moved by a token whose program was not read.
  mints.forEach((mint, i) => { const m = read[accounts.length + i], decimals = call.kind === 'SPL_TRANSFER' ? call.decimals : [...ctx.step.inputs, ...ctx.step.outputs].find(x => x.address === mint)?.decimals; if (!m || m.owner !== TOKEN || m.data.length !== 82 || m.data[45] !== 1 || m.data[44] !== decimals) fail('SOLANA_MINT_INVALID'); });
  const mint = call.kind === 'JUPITER_SWAP' ? call.inputMint : call.kind === 'SPL_TRANSFER' ? call.mint : SOL_MINT, before = token ? heldIn(at.get(a.source!) ?? null, wallet, mint) : lamports(own ?? null);
  if (before < amount) fail('AUTOMATION_WALLET_BALANCE_LOW');
  const route = call.kind === 'JUPITER_SWAP' ? await askRoute(ctx.jupiter ?? fail('JUPITER_UNAVAILABLE'), call, wallet, now) : null, keep = pinned(call, wallet);
  // Lookup tables are read from the chain. An address the policy reads is taken out of them, so it stays in the transaction where Privy can see it. Its place is left empty, never given to another.
  const tables: LookupTables = Object.fromEntries(Object.entries(route ? await verifyLookupTables(rpc, [...route.tables]) : {}).map(([address, list]) => [address, list.map(entry => keep.has(entry) ? '' : entry)]));
  const latest = rpcContextValue(await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])), blockhash = solanaAddress(latest.blockhash), lastValidBlockHeight = Number.isSafeInteger(latest.lastValidBlockHeight) ? latest.lastValidBlockHeight as number : fail('DELEGATION_RPC_UNAVAILABLE');
  const missing = new Set(a.open.map(o => o.address).filter(address => !exists(address))), price = route?.price ?? BigInt(SOLANA_MAINNET_TRANSFER.computeUnitPriceMicroLamports), most = mostUnits(call);
  const compile = (units: number, bid = price) => serializeMessageV0(compileMessageV0(wallet, solanaInstructions(call, wallet, { units, price: bid, missing, swap: route?.swap }), blockhash, tables));
  const watched = [wallet, a.destination, ...token ? [a.source!] : []], attempt = (message: Uint8Array) => simulateSolanaMessage(rpc, message, watched, 'AUTOMATION_WALLET').catch(refused);
  // The fee is checked against the most this may take before the node is asked, so that a wallet short of SOL reads as that and not as a failed simulation.
  const cost = (units: number) => solanaFee({ units: BigInt(units), price, opens: [...missing] }, a.wrapped), room = (units: number) => { if (lamports(own ?? null) < cost(units) + (token ? 0n : amount) + keptBack(call)) fail('AUTOMATION_WALLET_FEE_LOW'); };
  room(1);
  // The first look only counts units, so it bids nothing: a node takes the bid for all of them from the balance, and a wallet that can pay its run may not have that much.
  const probe = await attempt(compile(most, 0n)), units = Math.min(most, Math.ceil(probe.unitsConsumed * 1.2) + 10_000);
  room(units);
  const message = compile(units), run = await attempt(message), [left, arrived, source] = run.accounts, end = at.get(a.destination) ?? null;
  const into = (account: RawSolanaAccount) => a.open.some(o => o.address === a.destination) ? heldIn(account, call.recipient, call.kind === 'JUPITER_SWAP' ? call.outputMint : mint) : lamports(account), gained = into(arrived ?? null) - into(end);
  if (route ? gained < route.minimum : gained !== amount) fail('SIMULATION_REVERTED');
  if (token && before - heldIn(source ?? null, wallet, mint) !== amount) fail('SIMULATION_REVERTED');
  // And in SOL: what it was sent to spend, and what this run was said to cost. A route that takes more has no other place to show it.
  if (lamports(own ?? null) - lamports(left ?? null) > cost(units) + (token ? 0n : amount)) fail('SIMULATION_REVERTED');
  const prepared: Prepared = { message: toBase64(message), tables: usedOf(message, tables), lastValidBlockHeight }, bought = ctx.step.outputs[0];
  const plan: StepPlan = { stepIndex: ctx.step.index, chain, actionType: ctx.step.actionTypes[0] ?? 'unknown', adapterId: ctx.step.adapterId ?? 'unknown', targets: [targetOf(call)], spend: [{ asset: key, amount: need.amount }],
    expectedReceive: route && bought ? [{ asset: assetKey(bought), amount: route.quoted }] : [], minimumReceive: route && bought ? [{ asset: assetKey(bought), amount: route.minimum }] : [], recipient: `${chain}:${need.recipient}`, slippageBps: route ? ctx.step.slippageBps ?? 0 : 0,
    quotedAt: now.getTime(), destinationChain: null, healthFactorAfter: null, networkFee: cost(units).toString(), provenance: ctx.transport.provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_READ_ONLY', simulationHash: sha256Hex(message) };
  return { plan, prepared };
}

// The network fee includes rent on accounts missing at the instant of the check.
async function withinFee(ctx: StepContext, call: SolanaCall, p: Prepared): Promise<boolean> {
  const wallet = ctx.binding.walletAddress, run = runOf(call, wallet, p);
  if (!run) return false;
  const a = accountsOf(call, wallet), there = a.open.length ? (await readSolanaAccounts(reader(ctx), a.open.map(o => o.address))).accounts : [];
  const opens = a.open.filter((_, i) => !isOpen(there[i] ?? null)).map(o => o.address);
  return solanaFee({ ...run, opens }, a.wrapped) <= BigInt(enrollmentOf(ctx.grant).scope.maxNetworkFee);
}

export const solanaWalletDriver: StepDriver = {
  id: 'AUTOMATION_WALLET_SOLANA',
  supports: ({ binding }) => binding.mechanism === AUTOMATION_WALLET && binding.need.kind === 'AUTOMATION_WALLET_CALLS' && isSolana(binding.chain),
  /** A route is one answer of a moment: the price can leave it before the node runs it, and some are too long. Another is asked for once, and what fails again is about the run. */
  async simulate(ctx) {
    return prepareRun(ctx).catch((cause: unknown) => { if (needOf(ctx).call.kind === 'JUPITER_SWAP' && cause instanceof Error && ['SIMULATION_REVERTED', 'SOLANA_TRANSACTION_TOO_LARGE'].includes(cause.message)) return prepareRun(ctx); throw cause; });
  },
  async authorize(ctx, prepared) {
    const { scope } = enrollmentOf(ctx.grant), [call] = scope.calls, p = prepared as unknown as Prepared;
    return scope.calls.length === 1 && call && isSolanaCall(call) && scope.wallet === ctx.binding.walletAddress && runOf(call, scope.wallet, p) ? null : 'GRANT_SCOPE_EXCEEDED';
  },
  async sign(ctx, prepared) {
    if (ctx.transport.provenance !== 'MOCKED') fail('AUTOMATION_WALLET_EVM_ONLY');
    const p = prepared as unknown as Prepared, signer = ctx.walletSigner ?? fail('AUTOMATION_WALLET_KEY_MISSING'), { enrollment, scope } = enrollmentOf(ctx.grant), wallet = ctx.binding.walletAddress, message = fromBase64(p.message);
    const [call] = scope.calls;
    if (scope.calls.length !== 1 || !call || !isSolanaCall(call) || scope.wallet !== wallet || enrollment.owner === wallet) return fail('GRANT_SCOPE_EXCEEDED');
    if (!await withinFee(ctx, call, p)) fail('GRANT_SCOPE_EXCEEDED');
    const signed = await signer.signAutomationMessage({ walletId: enrollment.walletId, address: wallet }, message, `${ctx.grant.grantId}-${sha256Hex(message).slice(2, 34)}`);
    return { submission: { kind: 'AUTOMATION_WALLET_TRANSACTIONS', from: wallet, txs: [{ ...signed, method: needOf(ctx).call.kind.toLowerCase() }], hashes: [signed.hash], ...p }, calls: 1, nextNonce: null };
  },
  async broadcast(ctx, submission) {
    const rpc = reader(ctx), s = submission as unknown as Submission, tx = s.txs[0] ?? fail('RECONCILIATION_MISMATCH');
    if (ctx.transport.provenance !== 'MOCKED') fail('SUBMISSION_NOT_SENT');
    if (s.txs.length !== 1 || exactlyMessage(tx.raw, ctx.binding.walletAddress, fromBase64(s.message)).hash !== tx.hash) fail('RECONCILIATION_MISMATCH');
    if (await landed(rpc, tx.hash)) return;
    if (await height(rpc) > s.lastValidBlockHeight) fail('SUBMISSION_EXPIRED');
    // The same message on the state of now: a price that left the minimum behind stops here and costs nothing. Without its signature, which no node is shown before the owner's permission is read again.
    await simulateSolanaMessage(rpc, fromBase64(s.message), [ctx.binding.walletAddress], 'AUTOMATION_WALLET').catch(refused).catch(() => fail('SUBMISSION_NOT_SENT'));
    // An account that was there when the fee was checked can have been closed since, and this run would pay for it again: the ceiling is held to what it costs now.
    if (!await withinFee(ctx, needOf(ctx).call, s)) fail('SUBMISSION_NOT_SENT');
    if (!await ctx.mayBroadcast?.()) fail('SUBMISSION_NOT_SENT');
    assertExecutionEnabled();
    let sent: unknown;
    try { sent = await ctx.transport.rpc('sendTransaction', [tx.raw, { encoding: 'base64', skipPreflight: true, maxRetries: 5 }]); }
    // It may have been taken all the same. The next look says so, or its blockhash ends it.
    catch (cause) { throw new Error('SUBMISSION_BROADCAST_FAILED', { cause }); }
    if (sent !== tx.hash) fail('SUBMISSION_BROADCAST_FAILED');
  },
  async reconcile(ctx, submission): Promise<Reconciled> {
    const { need, call } = needOf(ctx), rpc = reader(ctx), wallet = ctx.binding.walletAddress, s = submission as unknown as Submission, tx = s.txs[0] ?? fail('RECONCILIATION_MISMATCH'), chain = ctx.step.chain, key = assetKey({ chain, address: need.asset });
    const pending: Reconciled = { status: 'PENDING', spent: [], received: [], evidence: { pending: tx.hash } }, evidence = (status: string, block: unknown, fee: unknown, more: Record<string, unknown> = {}) => ({ txs: [{ hash: tx.hash, method: tx.method, status, block }], payer: wallet, networkFee: String(fee ?? 0), provenance: ctx.transport.provenance, ...more });
    const status = await landed(rpc, tx.hash);
    if (!status) {
      // Its last block is final and it is in none: it can never happen. That releases the budget, so it is concluded only from a node that has seen that far: one behind it would not know of a run that landed.
      const final = await finality(rpc), again = await statusOf(rpc, tx.hash);
      if (final.height <= s.lastValidBlockHeight || again.found || again.slot < final.slot) return pending;
      return { status: 'REVERTED', spent: [], received: [], evidence: evidence('EXPIRED', null, 0), code: 'SUBMISSION_EXPIRED' };
    }
    if (status.confirmationStatus !== 'finalized') return pending;
    const answer = await rpc('getTransaction', [tx.hash, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]) as { slot?: unknown; transaction?: unknown[]; meta?: Record<string, unknown> | null } | null;
    if (!answer?.meta) return pending;
    const { meta, slot } = answer as { slot: unknown; transaction?: unknown[]; meta: Record<string, unknown> };
    if (answer.transaction?.[0] !== tx.raw) fail('RECONCILIATION_MISMATCH');
    if (meta.err !== null || status.err !== null) return { status: 'REVERTED', spent: [], received: [], evidence: evidence('FAILED', slot, meta.fee) };
    const run = runOf(call, wallet, s) ?? fail('RECONCILIATION_MISMATCH'), a = accountsOf(call, wallet), keys = parseMessageV0(fromBase64(s.message)).staticKeys, list = (value: unknown) => Array.isArray(value) ? value as Record<string, unknown>[] : [];
    const index = (address: string) => { const i = keys.indexOf(address); return i < 0 ? fail('RECONCILIATION_MISMATCH') : i; }, coin = (address: string) => solanaRpcU64(list(meta.postBalances)[index(address)]) - solanaRpcU64(list(meta.preBalances)[index(address)]);
    const of = (side: unknown, address: string, owner: string, mint: string) => { const row = list(side).find(x => x.accountIndex === index(address)); if (!row) return 0n; if (row.mint !== mint || row.owner !== owner) fail('RECONCILIATION_MISMATCH'); return solanaRpcU64((row.uiTokenAmount as { amount?: unknown } | undefined)?.amount); };
    const tokens = (address: string, owner: string, mint: string) => of(meta.postTokenBalances, address, owner, mint) - of(meta.preTokenBalances, address, owner, mint), amount = BigInt(call.amount);
    const bought = call.kind === 'JUPITER_SWAP' ? call.outputMint : null, spentMint = call.kind === 'JUPITER_SWAP' ? call.inputMint : call.kind === 'SPL_TRANSFER' ? call.mint : null;
    const gained = a.open.some(o => o.address === a.destination) ? tokens(a.destination, call.recipient, bought ?? spentMint!) : coin(a.destination);
    if (spentMint && !a.wrapped && tokens(a.source!, wallet, spentMint) !== -amount) fail('RECONCILIATION_MISMATCH');
    if (bought ? gained < run.minimum! : gained !== amount) fail('RECONCILIATION_MISMATCH');
    // Beside the network's fee: what the accounts this run opened hold from now on.
    const rent = a.open.filter(o => o.address !== a.wrapped && !list(meta.preTokenBalances).some(x => x.accountIndex === index(o.address))).reduce((n, o) => n + coin(o.address), 0n);
    return { status: 'CONFIRMED', spent: [{ asset: key, amount: need.amount }], received: bought ? [{ asset: assetKey({ chain, address: bought }), amount: gained }] : [], evidence: evidence('CONFIRMED', slot, meta.fee, { ...bought ? { minimum: run.minimum!.toString() } : {}, ...rent > 0n ? { accountRent: rent.toString() } : {} }) };
  },
};
