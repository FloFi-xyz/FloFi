// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: the private-message actions act only for a wallet this request proves (this browser's wallet session or the signed-in
 * account's linked wallet), never for a wallet named in the request alone; and a message is confirmed only from the sender's own execution
 * record as the owner-scoped History read returns it (a reconciled attempt), never from a transaction the browser sends.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  principals: [] as { namespace: 'eip155' | 'solana'; address: string }[],
  available: true,
  store: { available: vi.fn(), attach: vi.fn(), forSender: vi.fn(), confirm: vi.fn(), forTransactions: vi.fn() },
  detail: vi.fn(),
}));
vi.mock('../server/history-principals', () => ({ historyPrincipals: async () => h.principals }));
vi.mock('../server/flight-access', () => ({ withFlightAccess: (work: () => unknown) => work() }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: async () => true }) }));
vi.mock('../lib/dashboard/data-service', () => ({ loadDashboardRunDetail: (...args: unknown[]) => h.detail(...args) }));
vi.mock('../accounts/transfer-message-store', async original => ({ ...await original<typeof import('../accounts/transfer-message-store')>(),
  createTransferMessageStore: () => h.store, transferMessageSealKey: () => Buffer.alloc(32, 1) }));
const { attachTransferMessage, confirmTransferMessage, sentTransferMessage } = await import('./transfer-message-action');

const SENDER = '0x' + '1'.repeat(40), RECIPIENT = '0x' + '2'.repeat(40), STRANGER = '0x' + '3'.repeat(40);
const RUN = 'bat-' + 'a'.repeat(32), TX = '0x' + 'c'.repeat(64), FORGED = '0x' + 'f'.repeat(64);
const input = { runId: RUN, sender: SENDER, recipient: RECIPIENT, chain: 'eip155:8453', text: 'Pagamento do seu caderno' };
const run = (attempts: { transactionHash: string | null; reconciled: boolean }[], connection = 'CONNECTED') => ({ connection, account: SENDER,
  detail: connection === 'CONNECTED' ? { run: { runId: RUN, attempts: [] }, attempts: attempts.map((a, i) => ({ attemptId: `a${i}`, step: 'TRANSFER', state: 'CONFIRMED', ...a })),
    evidence: [], record: null, recordUnavailable: false, evidenceUnavailable: false } : null });

beforeEach(() => {
  h.principals = [{ namespace: 'eip155', address: SENDER }];
  for (const fn of Object.values(h.store)) fn.mockReset();
  h.store.available.mockResolvedValue(true); h.store.attach.mockResolvedValue(undefined); h.detail.mockReset();
});

describe('private transfer message actions', () => {
  it('attach acts only for a wallet this request proves; a named wallet alone is refused and nothing is stored', async () => {
    expect(await attachTransferMessage({ ...input, sender: STRANGER })).toEqual({ ok: false, code: 'TRANSFER_MESSAGE_SIGN_IN_REQUIRED' });
    h.principals = [];
    expect(await attachTransferMessage(input)).toEqual({ ok: false, code: 'TRANSFER_MESSAGE_SIGN_IN_REQUIRED' });
    expect(h.store.attach).not.toHaveBeenCalled();
  });

  it('attach keeps the message for the proven sender (checksummed input normalized), in the sender\'s ecosystem', async () => {
    expect(await attachTransferMessage({ ...input, sender: SENDER.toUpperCase().replace('0X', '0x') })).toEqual({ ok: true, value: null });
    expect(h.store.attach).toHaveBeenCalledWith(expect.objectContaining({ runId: RUN, sender: { namespace: 'eip155', address: SENDER },
      recipient: { namespace: 'eip155', address: RECIPIENT }, chain: 'eip155:8453', text: input.text }));
    // A Solana-shaped recipient for an EVM sender is refused.
    expect(await attachTransferMessage({ ...input, recipient: '5'.repeat(40) })).toEqual({ ok: false, code: 'TRANSFER_MESSAGE_INVALID' });
  });

  it('where the deployment keeps no messages, attach is refused (the transfer then stops before anything is sent)', async () => {
    h.store.available.mockResolvedValue(false);
    expect(await attachTransferMessage(input)).toEqual({ ok: false, code: 'TRANSFER_MESSAGES_UNAVAILABLE' });
    expect(h.store.attach).not.toHaveBeenCalled();
  });

  it('confirm reads only the sender\'s own run and binds its reconciled transaction, never one the browser sends', async () => {
    h.store.forSender.mockResolvedValue({ text: input.text, recipient: { namespace: 'eip155', address: RECIPIENT }, chain: 'eip155:8453', transaction: null });
    h.store.confirm.mockResolvedValue(true);
    h.detail.mockResolvedValueOnce(run([{ transactionHash: TX, reconciled: false }]));
    expect(await confirmTransferMessage({ runId: RUN, sender: SENDER, transaction: FORGED } as Parameters<typeof confirmTransferMessage>[0])).toEqual({ ok: true, value: { confirmed: false } });
    expect(h.store.confirm).not.toHaveBeenCalled();
    h.detail.mockResolvedValueOnce(run([{ transactionHash: TX, reconciled: true }]));
    expect(await confirmTransferMessage({ runId: RUN, sender: SENDER })).toEqual({ ok: true, value: { confirmed: true } });
    expect(h.detail).toHaveBeenLastCalledWith(SENDER, RUN);
    expect(h.store.confirm).toHaveBeenCalledWith({ namespace: 'eip155', address: SENDER }, RUN, TX, expect.any(Date));
    // Another owner's run reads as not found: nothing is confirmed.
    h.store.confirm.mockClear(); h.detail.mockResolvedValueOnce(run([], 'NOT_FOUND'));
    expect(await confirmTransferMessage({ runId: RUN, sender: SENDER })).toEqual({ ok: true, value: { confirmed: false } });
    expect(h.store.confirm).not.toHaveBeenCalled();
    // A wallet this request does not prove confirms nothing and reads no run.
    h.detail.mockClear();
    expect(await confirmTransferMessage({ runId: RUN, sender: STRANGER })).toEqual({ ok: false, code: 'TRANSFER_MESSAGE_SIGN_IN_REQUIRED' });
    expect(h.detail).not.toHaveBeenCalled();
  });

  it('the sender\'s details read only the proven sender\'s message', async () => {
    h.store.forSender.mockResolvedValue({ text: input.text, recipient: { namespace: 'eip155', address: RECIPIENT }, chain: 'eip155:8453', transaction: TX });
    expect(await sentTransferMessage({ runId: RUN, sender: SENDER })).toEqual({ ok: true, value: { text: input.text, confirmed: true } });
    expect(h.store.forSender).toHaveBeenCalledWith({ namespace: 'eip155', address: SENDER }, RUN);
    h.store.forSender.mockClear();
    expect(await sentTransferMessage({ runId: RUN, sender: RECIPIENT })).toEqual({ ok: false, code: 'TRANSFER_MESSAGE_SIGN_IN_REQUIRED' });
    expect(h.store.forSender).not.toHaveBeenCalled();
  });
});
