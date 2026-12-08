// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * V2-UX-TRANSFERS-002: the private message of a transfer — attached by its sender before the wallet is opened, confirmed from the sender's own
 * execution record once the transfer is reconciled, and read by the sender (Review, the record's details) and, once confirmed, by the recipient
 * (their History). Storage and its rules: `accounts/transfer-message-store.ts`.
 *
 * Authority is verified wallet ownership only (`historyPrincipals`: a wallet this browser proved, or one the signed-in FloFi account holds),
 * never an argument: the wallet named in a request must be one of them, or the request is refused (TRANSFER_MESSAGE_SIGN_IN_REQUIRED) and nothing
 * is read or written. A message is confirmed only from the sender's own run as the owner-scoped History read returns it (a reconciled attempt and
 * its transaction), never from a hash the browser sends. Nothing here simulates, reviews, signs or submits, nothing here is logged, and none of
 * these answers carries authority.
 *
 * Closed codes: TRANSFER_MESSAGES_UNAVAILABLE (0043, its grants or the sealing key missing: transfers without a message are unaffected),
 * TRANSFER_MESSAGE_SIGN_IN_REQUIRED, TRANSFER_MESSAGE_INVALID, TRANSFER_MESSAGE_LOCKED, TRANSFER_MESSAGES_RATE_LIMITED, the Flight gate's own
 * codes, TRANSFER_MESSAGE_REQUEST_FAILED.
 */
import { createTransferMessageStore, messageWallet, transferMessageSealKey, RUN_ID, type MessageWallet, type TransferMessageStore } from '../accounts/transfer-message-store';
import { loadDashboardRunDetail } from '../lib/dashboard/data-service';
import { fixedWindow } from '../platform/fixed-window';
import { withFlightAccess } from '../server/flight-access';
import { historyPrincipals } from '../server/history-principals';
import { platformStateHost } from '../server/platform-state-host';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown): { ok: false; code: string } =>
  ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'TRANSFER_MESSAGE_REQUEST_FAILED' });
const fail = (code: string): never => { throw new Error(code); };
/** Writes per sender wallet per window: generous for a person, a bound for automation. */
const WRITE_LIMIT = 120, WINDOW_SECONDS = 600;

async function messages(): Promise<{ store: TransferMessageStore; allow: ReturnType<typeof fixedWindow>['allow'] }> {
  let host: Awaited<ReturnType<typeof platformStateHost>>;
  try { host = await platformStateHost(); } catch { return fail('TRANSFER_MESSAGES_UNAVAILABLE'); }
  return { store: createTransferMessageStore(host.db, host.tenantId, transferMessageSealKey(process.env)), allow: fixedWindow(host.db, host.tenantId).allow };
}
/** The named wallet, only when this request proves it (this browser's wallet session, or the signed-in account's linked wallet). */
async function verified(account: unknown): Promise<MessageWallet> {
  if (typeof account !== 'string') return fail('TRANSFER_MESSAGE_SIGN_IN_REQUIRED');
  const evm = /^0x[0-9a-fA-F]{40}$/.test(account), wanted = evm ? account.toLowerCase() : account;
  const principal = (await historyPrincipals().catch(() => [])).find(p => p.namespace === (evm ? 'eip155' : 'solana') && p.address === wanted);
  return principal ? messageWallet(principal) : fail('TRANSFER_MESSAGE_SIGN_IN_REQUIRED');
}
/**
 * The confirmed transaction of the sender's run, read as the History reads it for that owner (another owner's run is NOT_FOUND): the first
 * reconciled attempt with a transaction. Null while it is not confirmed.
 */
async function confirmedTransaction(sender: MessageWallet, runId: string): Promise<string | null> {
  const read = await loadDashboardRunDetail(sender.address, runId);
  if (read.connection !== 'CONNECTED' || !read.detail) return null;
  return [...read.detail.attempts, ...read.detail.run.attempts ?? []].find(attempt => attempt.reconciled && attempt.transactionHash)?.transactionHash ?? null;
}

/** Whether private messages can be attached on this deployment (0043, its grants and the sealing key). */
export async function transferMessagesAvailable(): Promise<boolean> {
  try { return await (await messages()).store.available(); } catch { return false; }
}
/**
 * Attaches (or, before the transfer is confirmed, replaces) the message of one of the sender's transfer runs. Called by the sender's own Execute
 * before the wallet opens; a refusal stops that transfer before anything is prepared or sent.
 */
export async function attachTransferMessage(input: { readonly runId: string; readonly sender: string; readonly recipient: string; readonly chain: string;
  readonly text: string }): Promise<Result<null>> {
  try {
    return await withFlightAccess(async () => {
      const sender = await verified(input.sender);
      if (typeof input.runId !== 'string' || !RUN_ID.test(input.runId) || typeof input.recipient !== 'string' || typeof input.chain !== 'string'
        || typeof input.text !== 'string') fail('TRANSFER_MESSAGE_INVALID');
      const recipient = messageWallet({ namespace: sender.namespace, address: input.recipient });
      const { store, allow } = await messages();
      if (!await store.available()) fail('TRANSFER_MESSAGES_UNAVAILABLE');
      if (!await allow(`transfer-messages:${sender.namespace}:${sender.address}`, WRITE_LIMIT, WINDOW_SECONDS, new Date())) fail('TRANSFER_MESSAGES_RATE_LIMITED');
      await store.attach({ runId: input.runId, sender, recipient, chain: input.chain, text: input.text, now: new Date() });
      return { ok: true as const, value: null };
    });
  } catch (cause) { return failure(cause); }
}
/** Records the message's confirmed transaction from the sender's own run once it is reconciled (idempotent; nothing happens before). */
export async function confirmTransferMessage(input: { readonly runId: string; readonly sender: string }): Promise<Result<{ readonly confirmed: boolean }>> {
  try {
    return await withFlightAccess(async () => {
      const sender = await verified(input.sender);
      if (typeof input.runId !== 'string' || !RUN_ID.test(input.runId)) fail('TRANSFER_MESSAGE_INVALID');
      const { store } = await messages();
      const kept = await store.forSender(sender, input.runId);
      if (!kept) return { ok: true as const, value: { confirmed: false } };
      if (kept.transaction) return { ok: true as const, value: { confirmed: true } };
      const transaction = await confirmedTransaction(sender, input.runId);
      return { ok: true as const, value: { confirmed: transaction ? await store.confirm(sender, input.runId, transaction, new Date()) : false } };
    });
  } catch (cause) { return failure(cause); }
}
/** The sender's own message of one of their runs (its details), confirming it first when the run is reconciled. Null: none. */
export async function sentTransferMessage(input: { readonly runId: string; readonly sender: string }): Promise<Result<{ readonly text: string; readonly confirmed: boolean } | null>> {
  try {
    return await withFlightAccess(async () => {
      const sender = await verified(input.sender);
      if (typeof input.runId !== 'string' || !RUN_ID.test(input.runId)) return { ok: true as const, value: null };
      const { store } = await messages();
      if (!await store.available()) return { ok: true as const, value: null };
      const kept = await store.forSender(sender, input.runId);
      if (!kept) return { ok: true as const, value: null };
      let confirmed = kept.transaction !== null;
      if (!confirmed) {
        const transaction = await confirmedTransaction(sender, input.runId).catch(() => null);
        confirmed = transaction ? await store.confirm(sender, input.runId, transaction, new Date()) : false;
      }
      return { ok: true as const, value: { text: kept.text, confirmed } };
    });
  } catch (cause) { return failure(cause); }
}
