// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): a person's scheduled Solana payments, from the plan to the deposits back.
 *
 *   create    the terms and every date, written down. Nothing on the network yet
 *   OPEN      the wallet opens one nonce account for each payment (a deposit it gets back)
 *   PAY       the wallet signs every payment, together. FloFi keeps them only if they are exactly what it asked for; from here the worker sends each one on its day
 *   pause     FloFi stops sending. The signed payments are still good, and FloFi says so
 *   stop      FloFi erases what it has not sent, at once. Then
 *   RETURN    the wallet takes the nonce accounts back: nothing it signed for them can ever be used, by anybody, and the deposits return. The same step ends a plan whose payments are over
 *
 * FloFi signs nothing for the person. The seal (`payment.ts`) is a key made here for one request, used before this function returns, and never kept.
 */
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { assertSolanaTransferRecipientAccount, base58Encode, fromBase64, parseTransaction, readSolanaAccounts, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { accountOf, heldIn, isOpen, TOKEN_ACCOUNT_RENT } from '../delegation/automation-wallet-solana.ts';
import { assertExecutionEnabled } from '../server/execution-guard.ts';
import { paymentWindows, type PaymentDates } from './calendar.ts';
import { latestBlockhash, noncesNow, onMainnet, send, wouldFail, type NoncesNow, type SolanaRpc } from './network.ts';
import { checkedTerms, LIGHTHOUSE, MOST_PAYMENTS, NONCE_DEPOSIT, nonceAccount, OPENED_AT_ONCE, openNonces, ownerSigned, PAYMENT_FEE, paymentMessage, sealedForWallet, setupMessage, SETUP_FEE, TAKEN_BACK_AT_ONCE, takeBackNonces, WIRE_CHARACTERS, type PaymentTerms } from './payment.ts';
import type { Plan, ScheduledPaymentStore, WalletRequest } from './pg-store.ts';
import type { PaymentVault } from './vault.ts';
import type { AssetView, OverviewView, PaymentInput, PlanView, PreviewView, SigningView, StatusView, WalletStepView } from './views.ts';

/** `chain` is not here: there is one, Solana mainnet. */
export type ScheduledPaymentDeps = { readonly store: ScheduledPaymentStore; readonly vault: PaymentVault | null; readonly available: () => Promise<boolean>; readonly rpc: SolanaRpc; readonly now: () => Date };
const MOST_PLANS = 10, WALLET_RENT = 890_880n;
/** How long a request to the wallet is good for. Opening and returning end sooner by themselves, with the network's recent block. */
const REQUEST_SECONDS = 10 * 60;
/** This many slots after it was made, a transaction with a recent block (good for 150 blocks) can no longer arrive. */
const GONE_SLOTS = 400;
const SOL: AssetView = Object.freeze({ symbol: 'SOL', mint: null, decimals: 9 });
const ASSETS: readonly AssetView[] = Object.freeze([SOL, ...Object.values(SOLANA_MAINNET_TOKENS).filter(t => !t.native).map(t => ({ symbol: t.symbol, mint: t.mint, decimals: t.decimals }))]);
const fail = (code: string): never => { throw new Error(code); };

export function decimal(amount: bigint, decimals: number): string { const digits = amount.toString().padStart(decimals + 1, '0'), part = decimals ? digits.slice(-decimals).replace(/0+$/, '') : ''; return digits.slice(0, digits.length - decimals) + (part ? `.${part}` : ''); }
export function native(amount: unknown, decimals: number): string {
  const [, whole, part = ''] = typeof amount === 'string' ? /^(0|[1-9][0-9]{0,14})(?:\.([0-9]{1,18}))?$/.exec(amount) ?? [] : [];
  if (whole === undefined || part.replace(/0+$/, '').length > decimals) return fail('SCHEDULED_PAYMENT_AMOUNT_INVALID');
  return BigInt(whole + part.slice(0, decimals).padEnd(decimals, '0')).toString();
}
const sol = (lamports: bigint) => decimal(lamports, 9);
const assetOf = (mint: string | null) => ASSETS.find(a => a.mint === mint) ?? fail('SCHEDULED_PAYMENT_ASSET_UNSUPPORTED');
const termsOf = (plan: Pick<Plan, 'owner' | 'recipient' | 'mint' | 'decimals' | 'amount'>): PaymentTerms => ({ owner: plan.owner, recipient: plan.recipient, mint: plan.mint, decimals: plan.decimals, amount: plan.amount });
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const newPlanId = () => `sp_${[...randomBytes(16)].map(byte => 'abcdefghijklmnopqrstuvwxyz234567'[byte & 31]).join('')}`;
const chunks = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
/** Signs these messages and is gone: the key is not returned, stored or logged. */
function sealed(build: (seal: string) => readonly Uint8Array[]): { readonly seal: string; readonly messages: readonly Uint8Array[]; readonly transactions: readonly string[] } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'), seal = base58Encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)), messages = build(seal);
  return { seal, messages, transactions: messages.map(message => sealedForWallet(message, new Uint8Array(sign(null, message, privateKey)))) };
}
const planView = (plan: Plan): PlanView => ({ planId: plan.planId, version: plan.version, state: plan.state, recipient: plan.recipient, asset: assetOf(plan.mint), amount: decimal(BigInt(plan.amount), plan.decimals), dates: plan.dates,
  payments: plan.payments.map(p => ({ at: iso(p.window.from), until: iso(p.window.until), state: p.state, code: p.code, signature: ['SENT', 'PAID', 'UNCERTAIN'].includes(p.state) ? p.signature : null })), deposit: sol(NONCE_DEPOSIT * BigInt(plan.payments.length)) });

export function createScheduledPaymentService({ store, vault, rpc, now, available }: ScheduledPaymentDeps) {
  async function requireWorker() {
    assertExecutionEnabled();
    if (!vault) fail('SCHEDULED_PAYMENTS_NOT_ENABLED');
    if (!await available()) fail('SCHEDULED_PAYMENT_WORKER_UNAVAILABLE');
  }
  const seconds = () => Math.floor(now().getTime() / 1000);
  const view = async (owner: string, planId: string) => planView(await store.plan(owner, planId));
  function input(owner: string, raw: PaymentInput) {
    const asset = assetOf(raw.mint), terms = checkedTerms({ owner, recipient: raw.recipient, mint: asset.mint, decimals: asset.decimals, amount: native(raw.amount, asset.decimals) });
    return { asset, terms, windows: paymentWindows(raw.dates, now().getTime()) };
  }
  /** Reads the network once: who is paid is a wallet, the token is what FloFi lists, the program that holds the dates is there, and there is SOL to open the plan. */
  async function look(owner: string, raw: PaymentInput): Promise<PreviewView> {
    const { asset, terms, windows } = input(owner, raw), amount = BigInt(terms.amount), count = BigInt(windows.length), total = amount * count;
    await onMainnet(rpc);
    const token = asset.mint ? [accountOf(owner, asset.mint), accountOf(terms.recipient, asset.mint), asset.mint] : [];
    const [mine, theirs, lighthouse, from, to, mint] = (await readSolanaAccounts(rpc, [owner, terms.recipient, LIGHTHOUSE, ...token])).accounts;
    if (!lighthouse) fail('SCHEDULED_PAYMENT_PROGRAM_MISSING');
    try { assertSolanaTransferRecipientAccount(SOLANA_MAINNET_TRANSFER, theirs ?? null); } catch { fail('SCHEDULED_PAYMENT_RECIPIENT_NOT_WALLET'); }
    if (asset.mint && (!mint || mint.owner !== SOLANA_MAINNET_TRANSFER.programs.token || mint.data[44] !== asset.decimals)) fail('SCHEDULED_PAYMENT_ASSET_UNSUPPORTED');
    // The network refuses to leave a new wallet with less than this, so such a payment could never be made.
    if (!asset.mint && !theirs && amount < WALLET_RENT) fail('SCHEDULED_PAYMENT_AMOUNT_BELOW_NEW_WALLET');
    const deposit = NONCE_DEPOSIT * count, setup = SETUP_FEE * BigInt(Math.ceil(windows.length / OPENED_AT_ONCE) + 1), lamports = mine?.lamports ?? 0n;
    if (lamports < deposit + setup + WALLET_RENT) fail('SCHEDULED_PAYMENT_SOL_LOW');
    const rent = asset.mint && !isOpen(to ?? null) ? TOKEN_ACCOUNT_RENT : 0n, left = lamports - deposit - setup - WALLET_RENT, fees = PAYMENT_FEE * count + rent;
    return { payments: windows.map(w => ({ at: iso(w.from), until: iso(w.until) })), asset, amount: decimal(amount, asset.decimals), total: decimal(total, asset.decimals), recipient: terms.recipient, deposit: sol(deposit), setupFee: sol(setup),
      paymentFee: sol(PAYMENT_FEE), accountRent: asset.mint ? sol(TOKEN_ACCOUNT_RENT) : null, short: asset.mint ? heldIn(from ?? null, owner, asset.mint) < total || left < fees : left < total + fees };
  }
  const noncesOf = async (plan: Plan) => {
    await onMainnet(rpc);
    return noncesNow(rpc, plan.payments.map(p => p.nonceAccount));
  };
  function currentRequest(plan: Plan) {
    const request = plan.request ?? fail('SCHEDULED_PAYMENT_REQUEST_OVER');
    const valid = request.kind === 'OPEN' ? plan.state === 'DRAFT' || plan.state === 'SIGNING'
      : request.kind === 'PAY' ? plan.state === 'SIGNING' : request.kind === 'RETURN' && (plan.state === 'CANCELLING' || plan.state === 'FINISHED');
    if (!valid || request.sentAt !== null || request.expiresAt <= seconds()) fail('SCHEDULED_PAYMENT_REQUEST_OVER');
    return request;
  }
  /** Something that opens accounts was sent and may still arrive. Until it cannot, what is missing is not known to be missing. */
  const opening = (plan: Plan, { slot, nonces }: NoncesNow) => plan.request?.kind === 'OPEN' && plan.request.sentAt !== null && slot < plan.request.slot! + GONE_SLOTS && plan.payments.some((p, i) => !nonces[i] && plan.request!.accounts!.includes(p.nonceAccount));
  /** The slot to remember when deposits are there, and whether this read can say that none is: only one later than the last that showed them. */
  const seenIn = ({ slot, nonces }: NoncesNow) => nonces.some(Boolean) ? slot : null;
  const gone = (plan: Plan, now: NoncesNow) => !now.nonces.some(Boolean) && !opening(plan, now) && (plan.seenSlot === null || now.slot > plan.seenSlot);
  const mineOnly = (plan: Plan, { nonces }: NoncesNow) => { if (nonces.some(n => n && n.authority !== plan.owner)) fail('SCHEDULED_PAYMENT_NONCE_CHANGED'); };

  return {
    async overview(owner: string): Promise<OverviewView> { return { canSchedule: await available(), assets: ASSETS, mostPayments: MOST_PAYMENTS, plans: (await store.plans(owner)).map(planView) }; },
    async preview(owner: string, raw: PaymentInput) { await requireWorker(); return look(owner, raw); },
    /** `account`: the FloFi account of this request, if any. Deleting it stops the plan. */
    async create(owner: string, raw: PaymentInput, account: string | null = null): Promise<PlanView> {
      await requireWorker();
      await look(owner, raw);
      await requireWorker();
      const { terms, windows } = input(owner, raw), planId = newPlanId();
      await store.create({ planId, owner, recipient: terms.recipient, mint: terms.mint, decimals: terms.decimals, amount: terms.amount, dates: raw.dates as PaymentDates }, windows.map((window, i) => ({ window, nonceAccount: nonceAccount(owner, planId, i) })), MOST_PLANS, account);
      return view(owner, planId);
    },
    /** What the wallet signs next for this plan. Asking again makes a new request; the one before it is not accepted any more. `one`: a wallet that signs one transaction at a time opens the plan one at a time too,
     * because each of these is good for about a minute. */
    async prepare(owner: string, planId: string, one = false): Promise<WalletStepView> {
      const plan = await store.plan(owner, planId), seen = await noncesOf(plan), { nonces } = seen, at = seconds();
      const ask = async (kind: WalletRequest['kind'], built: ReturnType<typeof sealed>, more: Pick<WalletRequest, 'nonces' | 'accounts' | 'slot'> = {}): Promise<WalletStepView> => {
        if (kind !== 'RETURN') await requireWorker();
        await store.move(plan, { ...kind === 'PAY' ? { state: 'SIGNING' as const } : {}, request: { kind, seal: built.seal, messages: built.messages.map(toBase64), expiresAt: at + REQUEST_SECONDS, sentAt: null, ...more }, seenSlot: seenIn(seen) });
        return { kind, transactions: built.transactions, plan: await view(owner, planId) };
      };
      mineOnly(plan, seen);
      if (plan.state === 'DRAFT' || plan.state === 'SIGNING') {
        await requireWorker();
        if (plan.payments[0]!.window.until <= at + REQUEST_SECONDS) fail('SCHEDULED_PAYMENT_DATES_PASSED');
        const missing = plan.payments.filter((_, i) => !nonces[i]).map(p => p.position);
        if (opening(plan, seen)) fail('SCHEDULED_PAYMENT_CONFIRMING');
        if (missing.length) {
          const blockhash = await latestBlockhash(rpc), groups = chunks(missing, OPENED_AT_ONCE).slice(0, one ? 1 : undefined);
          return ask('OPEN', sealed(seal => groups.map(indexes => setupMessage(owner, openNonces(owner, planId, indexes), blockhash, seal, at + REQUEST_SECONDS))), { accounts: groups.flat().map(i => nonceAccount(owner, planId, i)), slot: seen.slot });
        }
        const values = nonces.map(n => n!.value);
        return ask('PAY', sealed(seal => plan.payments.map((p, i) => paymentMessage(termsOf(plan), p.window, { account: p.nonceAccount, value: values[i]! }, seal))), { nonces: values });
      }
      if (plan.state === 'CANCELLING' || plan.state === 'FINISHED') {
        const there = plan.payments.flatMap((p, i) => nonces[i] ? [{ account: p.nonceAccount, lamports: nonces[i]!.lamports }] : []);
        if (opening(plan, seen) || !there.length && !gone(plan, seen)) fail('SCHEDULED_PAYMENT_CONFIRMING');
        if (!there.length) { await store.move(plan, { state: plan.state === 'FINISHED' ? 'CLOSED' : 'CANCELLED', request: null }); return { kind: 'NONE', transactions: [], plan: await view(owner, planId) }; }
        // The operator's pause holds every transaction, this one too. It is said before the wallet is asked, not after.
        assertExecutionEnabled();
        const blockhash = await latestBlockhash(rpc);
        return ask('RETURN', sealed(seal => chunks(there, TAKEN_BACK_AT_ONCE).map(part => setupMessage(owner, takeBackNonces(owner, part), blockhash, seal, at + REQUEST_SECONDS))));
      }
      return { kind: 'NONE', transactions: [], plan: planView(plan) };
    },
    /** What FloFi Wallet's own screen says, only for a transaction this plan is waiting for. */
    async signing(owner: string, planId: string, wire: unknown): Promise<SigningView> {
      const plan = await store.plan(owner, planId), request = currentRequest(plan), asset = assetOf(plan.mint);
      assertExecutionEnabled();
      if (request.kind !== 'RETURN') await requireWorker();
      const message = (() => { try { return toBase64(parseTransaction(fromBase64(wire, WIRE_CHARACTERS)).message); } catch { return fail('SCHEDULED_PAYMENT_CHANGED_BY_WALLET'); } })(), index = request.messages.indexOf(message), of = request.messages.length;
      if (index < 0) fail('SCHEDULED_PAYMENT_CHANGED_BY_WALLET');
      const base = 'Solana Mainnet (real funds)';
      if (request.kind === 'PAY') { const { from, until } = plan.payments[index]!.window; return { title: `Scheduled payment ${index + 1} of ${of}`, action: `Pay ${decimal(BigInt(plan.amount), plan.decimals)} ${asset.symbol}`,
        description: `${base} · To ${plan.recipient} · Only between ${iso(from)} and ${iso(until)} · Network fee ${sol(PAYMENT_FEE)} SOL${plan.mint ? `, and up to ${sol(TOKEN_ACCOUNT_RENT)} SOL if the recipient has no ${asset.symbol} account that day` : ''} · FloFi sends it on its day`, later: true }; }
      return request.kind === 'OPEN' ? { title: `Prepare scheduled payments (${index + 1} of ${of})`, action: 'Set deposits aside', description: `${base} · ${sol(NONCE_DEPOSIT)} SOL for each payment, returned when the plan ends · Fee up to ${sol(SETUP_FEE)} SOL` }
        : { title: 'End scheduled payments', action: 'Take the deposits back', description: `${base} · Voids what is left of the plan and returns its deposits · Fee up to ${sol(SETUP_FEE)} SOL` };
    },
    /** What the wallet signed. Every transaction is exactly what was asked, or none is used. `version`: of the plan when it was asked. Another page may have asked again since, which is not the wallet's doing. */
    async submit(owner: string, planId: string, version: number, signed: readonly unknown[]): Promise<PlanView> {
      const plan = await store.plan(owner, planId);
      if (plan.version !== version) fail('SCHEDULED_PAYMENT_CHANGED');
      const request = currentRequest(plan);
      assertExecutionEnabled();
      if (request.kind !== 'RETURN') await requireWorker();
      if (request.kind !== 'PAY') await onMainnet(rpc);
      if (signed.length !== request.messages.length) fail('SCHEDULED_PAYMENT_SIGNATURE_INVALID');
      const checked = request.messages.map((message, i) => ownerSigned(signed[i], fromBase64(message), owner, request.seal));
      if (request.kind === 'PAY') {
        if (plan.state !== 'SIGNING' || checked.length !== plan.payments.length) fail('SCHEDULED_PAYMENT_CHANGED');
        await store.signed(plan, request.seal, checked.map((c, i) => ({ position: plan.payments[i]!.position, nonceValue: request.nonces![i]!, signed: (vault ?? fail('SCHEDULED_PAYMENTS_NOT_ENABLED')).seal({ owner, planId, index: plan.payments[i]!.position }, c.raw) })));
        return view(owner, planId);
      }
      // Before anything is sent every one of them passes, so that a plan is not left half open for a reason that was already there.
      for (const c of checked) if (await wouldFail(rpc, c.raw)) fail('SCHEDULED_PAYMENT_SETUP_REFUSED');
      if (request.kind === 'OPEN') await requireWorker();
      await store.move(plan, { request: { ...request, sentAt: seconds() } });
      // From here an answer that does not come says nothing about whether it arrived: `status` reads the network for that.
      for (const c of checked) await send(rpc, c.raw).catch(() => undefined);
      return view(owner, planId);
    },
    /** Whether what was last sent has arrived. Closes a plan whose nonce accounts are all gone. */
    async status(owner: string, planId: string): Promise<StatusView> {
      const plan = await store.plan(owner, planId);
      if (!['DRAFT', 'SIGNING', 'CANCELLING', 'FINISHED'].includes(plan.state)) return { ready: true, plan: planView(plan) };
      const seen = await noncesOf(plan), there = seen.nonces.filter(Boolean).length;
      if (plan.state === 'DRAFT' && there === plan.payments.length) { await store.move(plan, { state: 'SIGNING', request: null, seenSlot: seenIn(seen) }); return { ready: true, plan: await view(owner, planId) }; }
      if (plan.state === 'DRAFT' || plan.state === 'SIGNING') return { ready: !opening(plan, seen), plan: planView(plan) };
      if (!gone(plan, seen)) return { ready: false, plan: planView(plan) };
      await store.move(plan, { state: plan.state === 'FINISHED' ? 'CLOSED' : 'CANCELLED', request: null });
      return { ready: true, plan: await view(owner, planId) };
    },
    async setPaused(owner: string, planId: string, paused: boolean): Promise<PlanView> {
      const plan = await store.plan(owner, planId);
      if (!paused) await requireWorker();
      if (plan.state !== (paused ? 'ACTIVE' : 'PAUSED')) fail('SCHEDULED_PAYMENT_CHANGED');
      await store.move(plan, { state: paused ? 'PAUSED' : 'ACTIVE' });
      return view(owner, planId);
    },
    async stop(owner: string, planId: string): Promise<PlanView> {
      const plan = await store.plan(owner, planId);
      if (!['DRAFT', 'SIGNING', 'ACTIVE', 'PAUSED'].includes(plan.state)) fail('SCHEDULED_PAYMENT_CHANGED');
      // Stopping does not wait for the network: if it does not answer, what may still arrive is assumed to.
      const seen = await noncesOf(plan).catch(() => null);
      await store.stop(plan, plan.request?.kind === 'OPEN' && plan.request.sentAt !== null && (!seen || opening(plan, seen)) ? plan.request : null, seen && seenIn(seen));
      return view(owner, planId);
    },
  };
}
export type ScheduledPaymentService = ReturnType<typeof createScheduledPaymentService>;
