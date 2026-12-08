// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the wallet activity GET route reads only for the wallet's owner, same-origin, never cached. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.fn(async (work: () => Promise<unknown>) => work());
const principals = vi.fn(async () => [{ namespace: 'eip155', address: '0x' + 'a'.repeat(40) }]);
const read = vi.fn(async (input: { account: string; cursor: string | null }) => ({ account: input.account, transfers: [], coverage: [], cursor: null, hidden: 0 }));
vi.mock('../../../../server/flight-access', () => ({ withFlightAccess: (work: () => Promise<unknown>) => access(work) }));
vi.mock('../../../../server/history-principals', () => ({ historyPrincipals: () => principals() }));
vi.mock('../../../../server/wallet-activity', async importOriginal => ({ ...await importOriginal<typeof import('../../../../server/wallet-activity')>(),
  readWalletActivity: (input: { account: string; cursor: string | null }) => read(input) }));
// V2-UX-TRANSFERS-002: the private-message store as the route sees it (controlled per test; unavailable by default).
const messages = { available: vi.fn(async () => false), forTransactions: vi.fn<(viewer: unknown, transactions: readonly string[]) => Promise<Map<string, { text: string; role: 'SENDER' | 'RECIPIENT' }>>>(async () => new Map()) };
vi.mock('../../../../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../../../../accounts/transfer-message-store', async importOriginal => ({ ...await importOriginal<typeof import('../../../../accounts/transfer-message-store')>(),
  createTransferMessageStore: () => messages }));
const { GET } = await import('./route');
const owner = '0x' + 'a'.repeat(40);
const get = (query = '', headers: Record<string, string> = { 'sec-fetch-site': 'same-origin', 'x-flofi-account': owner }) =>
  GET(new Request(`https://flofi.test/api/dashboard/activity${query}`, { headers }));

describe('GET /api/dashboard/activity', () => {
  beforeEach(() => { access.mockClear(); read.mockClear(); principals.mockClear(); });
  it('reads one page for a wallet this browser or the signed-in account holds, through the Flight boundary, never cached', async () => {
    const response = await get('', { 'sec-fetch-site': 'same-origin', 'x-flofi-account': owner, 'x-flofi-cursor': 'abc' });
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(read).toHaveBeenCalledWith({ account: owner, cursor: 'abc' }); expect(access).toHaveBeenCalledTimes(1);
  });
  it('refuses another wallet (no proof, no account link) without reading anything', async () => {
    const response = await get('', { 'sec-fetch-site': 'same-origin', 'x-flofi-account': '0x' + 'b'.repeat(40) });
    expect(response.status).toBe(403); expect(await response.json()).toEqual({ ok: false, code: 'ACTIVITY_SIGN_IN_REQUIRED' }); expect(read).not.toHaveBeenCalled();
  });
  it.each([['', { 'sec-fetch-site': 'cross-site', 'x-flofi-account': owner }, 403], ['', { 'sec-fetch-site': 'same-origin' }, 400], [`?account=${owner}`, undefined, 400],
    ['?cursor=abc', undefined, 400], ['', { 'sec-fetch-site': 'same-origin', 'x-flofi-account': owner, 'x-flofi-cursor': 'bad cursor!' }, 400], ['?other=1', undefined, 400]] as const)('refuses a cross-origin or malformed request (%s)', async (query, headers, status) => {
    const response = await get(query, headers as Record<string, string> | undefined);
    expect(response.status).toBe(status); expect(read).not.toHaveBeenCalled();
  });
  it('a wallet over its read limit answers 429 with a closed code', async () => {
    read.mockRejectedValueOnce(new Error('ACTIVITY_RATE_LIMITED'));
    const response = await get(); expect(response.status).toBe(429); expect(await response.json()).toEqual({ ok: false, code: 'ACTIVITY_RATE_LIMITED' });
  });
  it('a provider failure answers a closed code, never a message', async () => {
    read.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.1:443'));
    const response = await get();
    expect(response.status).toBe(500); expect(await response.json()).toEqual({ ok: false, code: 'ACTIVITY_READ_UNAVAILABLE' });
  });
  it('lives on the product host: never in the FloFi Wallet origin namespace, which the product proxy answers 404', async () => {
    const { isWalletPath } = await import('../../../../accounts/wallet-origin');
    expect(isWalletPath('/api/dashboard/activity')).toBe(false);
    expect(isWalletPath('/api/wallet/activity')).toBe(true);
  });
});

describe('GET /api/dashboard/activity — private transfer messages (V2-UX-TRANSFERS-002)', () => {
  const leg = (n: number, direction: 'IN' | 'OUT') => ({ id: `eip155:8453:${n}`, network: 'base', networkName: 'Base', chain: 'eip155:8453', direction, kind: 'TRANSFER', category: 'TOKEN',
    asset: { symbol: 'USDC', decimals: 6, address: null, logo: null }, amount: '1', counterparty: null, transaction: '0x' + String(n).repeat(64), explorerUrl: null,
    timestamp: null, block: null, status: 'CONFIRMED' });
  beforeEach(() => { messages.available.mockReset(); messages.forTransactions.mockReset(); read.mockClear(); });
  it('adds a confirmed message only for the authorized wallet, and only where it received (IN) or sent (OUT) it', async () => {
    read.mockResolvedValueOnce({ account: owner, transfers: [leg(1, 'IN'), leg(2, 'IN'), leg(3, 'OUT')], coverage: [], cursor: null, hidden: 0 } as never);
    messages.available.mockResolvedValue(true);
    messages.forTransactions.mockResolvedValue(new Map([['0x' + '1'.repeat(64), { text: 'Pagamento do seu caderno', role: 'RECIPIENT' as const }],
      // A message this wallet SENT, but the page lists the transaction as received: never attached to the wrong direction.
      ['0x' + '2'.repeat(64), { text: 'not this one', role: 'SENDER' as const }], ['0x' + '3'.repeat(64), { text: 'Obrigado', role: 'SENDER' as const }]]));
    const body = await (await get()).json() as { value: { transfers: { message?: string }[] } };
    expect(body.value.transfers.map(t => t.message ?? null)).toEqual(['Pagamento do seu caderno', null, 'Obrigado']);
    expect(messages.forTransactions).toHaveBeenCalledWith({ namespace: 'eip155', address: owner }, ['0x' + '1'.repeat(64), '0x' + '2'.repeat(64), '0x' + '3'.repeat(64)]);
  });
  it('a wallet the request does not prove reads no messages; a message store that fails leaves the activity as read', async () => {
    await get('', { 'sec-fetch-site': 'same-origin', 'x-flofi-account': '0x' + 'b'.repeat(40) });
    expect(messages.forTransactions).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ account: owner, transfers: [leg(1, 'IN')], coverage: [], cursor: null, hidden: 0 } as never);
    messages.available.mockResolvedValue(true); messages.forTransactions.mockRejectedValue(new Error('connection lost'));
    const response = await get();
    expect(response.status).toBe(200);
    expect(((await response.json()) as { value: { transfers: { message?: string }[] } }).value.transfers[0]!.message).toBeUndefined();
  });
});

