// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): sends signed payments on their day, on the worker. It holds no signing key and builds nothing it could send: it has the owner's bytes, or it has nothing.
 *
 *   before   the stored payment opens, is exactly what its row says, its nonce account still holds the value it was signed with, and the network itself runs it without failing. A failed transaction would
 *            spend the payment and its fee, so one that does not pass is not sent: it is looked at again until its window ends, and is then missed, with the reason
 *   sending  recorded before the bytes leave (`store.sending`), and only while the plan is active. Whatever happens after that, the same bytes are the only ones that can be sent again, and the network
 *            takes them once
 *   after    the network's own answer for that signature, once it is final. No answer is never read as "not paid"
 */
import { executionRefusal } from '../server/execution-guard.ts';
import { landed, noncesNow, onMainnet, send, wouldFail, type SolanaRpc } from './network.ts';
import { ownerSigned, paymentMessage } from './payment.ts';
import { KEPT_DAYS, type DuePayment, type PaymentState, type ScheduledPaymentStore } from './pg-store.ts';
import type { PaymentVault } from './vault.ts';

export type RunnerDeps = { readonly store: ScheduledPaymentStore; readonly vault: PaymentVault; readonly rpc: SolanaRpc; readonly now: () => Date; readonly paused?: () => string | null;
  /** Codes and the plan's own id. Never an address, an amount or a transaction. */ readonly log: (event: string, fields: Readonly<Record<string, string | number>>) => void };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, codeOf = (cause: unknown) => cause instanceof Error && CODE.test(cause.message) ? cause.message : 'NETWORK_UNAVAILABLE';
const LEASE_MS = 120_000, AT_ONCE = 10, SWEEP_MS = 40_000;
/** The network's clock can be behind this one, and a last block takes a while to be final. */
const SETTLED_SECONDS = 15 * 60, /** After this long without an answer, a person has to look. */ UNANSWERED_SECONDS = 24 * 3_600;

/** What the network said, in FloFi's words. `last`: the place of the payment itself, after which there is nothing. */
export function whyItFails(err: unknown, last: number): string {
  const said = JSON.stringify(err) ?? '', [at, why] = (err as { InstructionError?: [number, unknown] } | null)?.InstructionError ?? [], custom = (why as { Custom?: number } | undefined)?.Custom;
  // The payer is the first account. Any other one left with too little is the recipient's.
  const rent = (err as { InsufficientFundsForRent?: { account_index?: number } } | null)?.InsufficientFundsForRent;
  if (rent?.account_index) return 'RECIPIENT_BELOW_RENT';
  if (/InsufficientFundsFor(Fee|Rent)/.test(said)) return 'SOL_LOW';
  if (/BlockhashNotFound/.test(said) || at === 0) return 'NONCE_CHANGED';
  if (at === 3) return 'NOT_YET';
  if (at === 4) return 'WINDOW_OVER';
  if (at === last && custom === 1) return 'BALANCE_LOW';
  if (at === last && custom === 17) return 'ACCOUNT_FROZEN';
  if (at === last - 1 && at === 5) return custom === 1 ? 'SOL_LOW' : 'RECIPIENT_ACCOUNT_CHANGED';
  return 'SIMULATION_FAILED';
}

export function createScheduledPaymentRunner({ store, vault, rpc, now, log, paused = () => executionRefusal(process.env) }: RunnerDeps) {
  const step = async (due: DuePayment, from: PaymentState, state: PaymentState, code: string | null, wait: number | null, signature: string | null = null) => {
    if (await store.step(due, from, { state, code, next: wait === null ? null : new Date(now().getTime() + wait * 1000) }, signature) && (state !== from || code)) log('scheduled_payment.step', { plan: due.plan.planId, position: due.payment.position, state, ...code ? { code } : {} });
  };
  /** The owner's own bytes: opened, and exactly the payment its row describes. */
  function bytesOf({ plan, payment }: DuePayment): { readonly raw: string; readonly signature: string } {
    if (!payment.signed || !payment.nonceValue || !plan.seal) throw new Error('SCHEDULED_PAYMENT_NOT_SIGNED');
    const raw = vault.open({ owner: plan.owner, planId: plan.planId, index: payment.position }, payment.signed);
    const checked = ownerSigned(raw, paymentMessage(plan, payment.window, { account: payment.nonceAccount, value: payment.nonceValue }, plan.seal), plan.owner, plan.seal);
    if (payment.signature && checked.signature !== payment.signature) throw new Error('SCHEDULED_PAYMENT_SIGNATURE_INVALID');
    return checked;
  }
  /** What the network knows of it. True: it is there, and what follows from that is recorded. */
  async function found(due: DuePayment, from: PaymentState, signature: string): Promise<boolean> {
    const at = await landed(rpc, signature);
    if (!at) return false;
    await (at.final ? step(due, from, at.failed ? 'FAILED' : 'PAID', at.failed ? 'FAILED_ON_NETWORK' : null, null, signature) : step(due, from, 'SENT', null, 30, signature));
    return true;
  }
  /** Null: it can be sent now. Otherwise why not. */
  async function refusal(due: DuePayment, raw: string): Promise<string | null> {
    const { plan, payment } = due, { nonces: [nonce] } = await noncesNow(rpc, [payment.nonceAccount]);
    if (!nonce) return 'NONCE_TAKEN_BACK';
    if (nonce.value !== payment.nonceValue || nonce.authority !== plan.owner) return 'NONCE_CHANGED';
    const failing = await wouldFail(rpc, raw);
    return failing && whyItFails(failing.err, plan.mint ? 6 : 5);
  }
  /** Not knowing whether it left is what `SENT` is for: the next look asks the network. */
  async function deliver({ plan, payment }: DuePayment, raw: string): Promise<void> {
    log('scheduled_payment.sending', { plan: plan.planId, position: payment.position });
    await send(rpc, raw).catch((cause: unknown) => log('scheduled_payment.send_unanswered', { plan: plan.planId, position: payment.position, code: codeOf(cause) }));
  }
  async function look(due: DuePayment): Promise<void> {
    const { plan, payment } = due, at = Math.floor(now().getTime() / 1000), { from, until } = payment.window, again = at > from + 3_600 ? 300 : 60;
    if (payment.state === 'SENT') {
      if (await found(due, 'SENT', payment.signature!)) return;
      if (at < until && plan.state === 'ACTIVE' && !paused()) {
        const { raw, signature } = bytesOf(due), why = await refusal(due, raw);
        if (why) return step(due, 'SENT', 'SENT', why, 60);
        if (await store.sending(due, signature, new Date(now().getTime() + 60_000))) await deliver(due, raw);
        return;
      }
      if (at < until + SETTLED_SECONDS) return step(due, 'SENT', 'SENT', null, 60);
      const { clock, nonces: [nonce] } = await noncesNow(rpc, [payment.nonceAccount]);
      // Its nonce was never used and, by the clock of the very node that says so, its window is over: it was not made and it cannot be made any more. A node that is behind says neither.
      if (nonce?.value === payment.nonceValue && clock >= until) return step(due, 'SENT', 'MISSED', 'NOT_ACCEPTED', null);
      return at < until + UNANSWERED_SECONDS ? step(due, 'SENT', 'SENT', 'NO_ANSWER', 600) : step(due, 'SENT', 'UNCERTAIN', 'NO_ANSWER', null);
    }
    // Never sent from here, and nobody else has it: one look at the network, and it is over.
    if (at >= until) {
      const known = (() => { try { return bytesOf(due).signature; } catch { return null; } })();
      if (!known || !await found(due, 'WAITING', known)) await step(due, 'WAITING', 'MISSED', plan.state === 'PAUSED' ? 'PLAN_PAUSED' : payment.code ?? 'NOT_SENT_IN_TIME', null);
      return;
    }
    const held = paused();
    if (held) return step(due, 'WAITING', 'WAITING', held, again);
    const { raw, signature } = bytesOf(due), why = await refusal(due, raw);
    if (why) { if ((why === 'NONCE_CHANGED' || why === 'NONCE_TAKEN_BACK') && await found(due, 'WAITING', signature)) return; return step(due, 'WAITING', 'WAITING', why, again); }
    if (await store.sending(due, signature, new Date(now().getTime() + 30_000))) await deliver(due, raw);
  }
  return {
    /** One pass over what is due. A payment that could not be looked at keeps its state and is looked at again. */
    async run(): Promise<{ readonly looked: number }> {
      const started = now().getTime();
      let looked = 0, checked = false;
      await store.prune(new Date(started - KEPT_DAYS * 86_400_000));
      while (now().getTime() - started < SWEEP_MS) {
        const due = await store.due(now(), AT_ONCE, LEASE_MS);
        if (!due.length) break;
        try { if (!checked) { await onMainnet(rpc); checked = true; } } catch (cause) { for (const item of due) await step(item, item.payment.state, item.payment.state, codeOf(cause), 60); return { looked }; }
        for (const item of due) { looked += 1; try { await look(item); } catch (cause) { await step(item, item.payment.state, item.payment.state, codeOf(cause), 60); } }
        if (due.length < AT_ONCE) break;
      }
      return { looked };
    },
  };
}
