// SPDX-License-Identifier: AGPL-3.0-only
/** Two pages open on one new automation wallet: FloFi's key is not added for a setup that was closed, and one added late is taken off before the wallet is used again. No Privy, no server. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ overview: vi.fn(), revoke: vi.fn(), complete: vi.fn(), remove: vi.fn(async () => undefined), add: vi.fn(async () => undefined) }));
vi.mock('../app/delegation-action', () => ({ delegationOverview: f.overview, credentialRevoke: f.revoke, credentialRevocationComplete: f.complete }));
vi.mock('../accounts/privy-context', () => ({ currentFloFiPrivy: () => ({ authenticated: true, automation: { wallets: ['0xa', '0xb'], removeSigners: f.remove, addSigner: f.add } }), useFloFiPrivy: () => null }));
const { addKey, freeWallets, prepareOn } = await import('./automatic-setup');

const owner = { namespace: 'eip155', address: '0xowner' } as never, grant = (grantId: string, walletAddress: string, state: string, more: object = {}) => ({ grantId, walletAddress, state, mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1', ...more });
const CLOSED = { interrupted: true, absent: true }, overview = (grants: readonly object[], authorizations: readonly object[] = []) => f.overview.mockResolvedValue({ ok: true, value: { credentials: [{ grants }], authorizations } });
beforeEach(() => { vi.clearAllMocks(); f.complete.mockResolvedValue({ ok: true, value: { state: 'FAILED', interrupted: true } }); });

describe('the wallets a new setup can use', () => {
  it('come with their last closed setup, and nothing is asked or taken off for one that is clear', async () => {
    const last = grant('new', '0xa', 'FAILED', CLOSED); overview([last, grant('old', '0xa', 'FAILED')]); expect(await freeWallets(owner)).toEqual([{ address: '0xa', closed: last }, { address: '0xb', closed: null }]); expect(f.revoke).not.toHaveBeenCalled();
  });
  it('are not one an automation has, nor one whose open setup could not be cleared', async () => {
    overview([grant('used', '0xa', 'ACTIVE'), grant('open', '0xb', 'PENDING_SIGNATURE'), grant('before', '0xb', 'FAILED', CLOSED)], [{ wallet: { grantId: 'used' } }]); f.revoke.mockResolvedValue({ ok: false, code: 'AUTOMATION_WALLET_IN_USE' });
    expect(await freeWallets(owner)).toEqual([]); expect(f.revoke).toHaveBeenCalledExactlyOnceWith(owner, 'open');
  });
});
describe('a wallet refused for having a key', () => {
  const free = { address: '0xa', closed: grant('new', '0xa', 'FAILED', CLOSED) } as never, IN_USE = { ok: false, code: 'AUTOMATION_WALLET_IN_USE' }, OK = { ok: true };
  it('is asked for again once its last closed setup took the key off', async () => {
    f.revoke.mockResolvedValue({ ok: true, value: { state: 'FAILED', interrupted: true, revocation: { kind: 'REMOVE_AUTOMATION_SIGNER' } } }); const prepare = vi.fn<() => Promise<{ ok: boolean; code?: string }>>().mockResolvedValueOnce(IN_USE).mockResolvedValueOnce(OK);
    expect(await prepareOn(owner, free, prepare)).toEqual(OK); expect(f.revoke).toHaveBeenCalledExactlyOnceWith(owner, 'new'); expect(f.remove).toHaveBeenCalledExactlyOnceWith('0xa'); expect(f.complete).toHaveBeenCalledExactlyOnceWith(owner, 'new', {}); expect(prepare).toHaveBeenCalledTimes(2);
  });
  it('stays refused where FloFi does not offer to take it off, where nothing was closed on it, and for any other reason', async () => {
    f.revoke.mockResolvedValue(IN_USE); const prepare = vi.fn(async () => IN_USE); expect(await prepareOn(owner, free, prepare)).toEqual(IN_USE); expect(prepare).toHaveBeenCalledTimes(1); expect(f.remove).not.toHaveBeenCalled(); f.revoke.mockClear();
    expect(await prepareOn(owner, { address: '0xa', closed: null }, prepare)).toEqual(IN_USE); for (const answer of [OK, { ok: false, code: 'PASSKEY_REQUIRED' }]) expect(await prepareOn(owner, free, async () => answer)).toEqual(answer); expect(f.revoke).not.toHaveBeenCalled();
  });
});
describe('the key of a setup', () => {
  const mine = grant('mine', '0xa', 'PENDING_SIGNATURE') as never, key = { signerId: 'flofi', policyId: 'policy' };
  it('is added while FloFi waits for it', async () => { overview([mine]); const same = vi.fn(); expect(await addKey(owner, mine, key, same)).toEqual({ ok: true }); expect(same).toHaveBeenCalledTimes(1); expect(f.add).toHaveBeenCalledExactlyOnceWith('0xa', key); });
  it('is not added once another page closed or replaced the setup, when that could not be read, or on another account', async () => {
    for (const grants of [[grant('mine', '0xa', 'FAILED')], [grant('newer', '0xa', 'PENDING_SIGNATURE')], []]) { overview(grants); expect(await addKey(owner, mine, key, () => undefined)).toEqual({ ok: false, code: 'AUTOMATION_SETUP_CLOSED' }); }
    f.overview.mockResolvedValue({ ok: false, code: 'DELEGATION_UNAVAILABLE' }); expect(await addKey(owner, mine, key, () => undefined)).toEqual({ ok: false, code: 'DELEGATION_UNAVAILABLE' });
    overview([mine]); await expect(addKey(owner, mine, key, () => { throw new Error('WALLET_AUTHORITY_CHANGED'); })).rejects.toThrow('WALLET_AUTHORITY_CHANGED'); expect(f.add).not.toHaveBeenCalled();
  });
});
