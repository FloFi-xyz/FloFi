// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02): every private surface names the one thing in the way, and one step that does not sign or move funds.
import { describe, expect, it } from 'vitest';
import { cloakAccessAction, cloakAccessReason, cloakAccessState, type CloakAccessInputs, type CloakAccessState } from './access';

const ready: CloakAccessInputs = { signedIn: true, scope: 'S'.repeat(32), restoring: false, wallet: { issue: null }, otherProfile: false,
  cloak: { status: 'locked', code: null, mine: false } };
const state = (patch: Partial<CloakAccessInputs>) => cloakAccessState({ ...ready, ...patch });

describe('Cloak access state', () => {
  it('names the first obstacle, in order: account, wallet, network, the wallet session, capability, profile, availability, unlock', () => {
    expect(state({ signedIn: null })).toBe('CHECKING');
    expect(state({ signedIn: false })).toBe('SIGN_IN');
    expect(state({ scope: null })).toBe('SIGN_IN');
    expect(state({ wallet: null })).toBe('CONNECT_SOLANA');
    expect(state({ wallet: null, restoring: true })).toBe('CHECKING');
    expect(state({ wallet: { issue: 'NETWORK' } })).toBe('WRONG_NETWORK');
    expect(state({ wallet: { issue: 'INACTIVE' } })).toBe('RECONNECT_WALLET');
    expect(state({ wallet: { issue: 'CAPABILITY' } })).toBe('UNSUPPORTED_WALLET');
    expect(state({ otherProfile: true })).toBe('OTHER_PROFILE');
    expect(state({ cloak: { status: 'failed', code: 'CLOAK_RPC_UNAVAILABLE', mine: false } })).toBe('UNAVAILABLE');
    expect(state({ cloak: { status: 'failed', code: 'CLOAK_SIGNATURE_REJECTED', mine: false } })).toBe('LOCKED');
    expect(state({})).toBe('LOCKED');
    expect(state({ cloak: { status: 'ready', code: null, mine: true } })).toBe('UNLOCKED');
    // An unlocked account of another wallet is not this wallet's.
    expect(state({ cloak: { status: 'ready', code: null, mine: false } })).toBe('LOCKED');
    // Signed out wins over any wallet fact: nothing private is offered without the FloFi account.
    expect(state({ signedIn: false, wallet: { issue: null }, cloak: { status: 'ready', code: null, mine: true } })).toBe('SIGN_IN');
  });
  it('offers one step per state, and none that signs or moves funds', () => {
    const all: CloakAccessState[] = ['CHECKING', 'SIGN_IN', 'CONNECT_SOLANA', 'WRONG_NETWORK', 'RECONNECT_WALLET', 'UNSUPPORTED_WALLET', 'OTHER_PROFILE', 'UNAVAILABLE', 'LOCKED', 'UNLOCKED'];
    expect(Object.fromEntries(all.map(s => [s, cloakAccessAction(s)]))).toEqual({ CHECKING: null, SIGN_IN: 'SIGN_IN', CONNECT_SOLANA: 'CONNECT_SOLANA',
      WRONG_NETWORK: 'SWITCH_NETWORK', RECONNECT_WALLET: 'RECONNECT_WALLET', UNSUPPORTED_WALLET: 'CHOOSE_WALLET', OTHER_PROFILE: null, UNAVAILABLE: 'RETRY', LOCKED: 'UNLOCK', UNLOCKED: null });
    for (const s of all) for (const pt of [true, false]) {
      const reason = cloakAccessReason(s, pt);
      expect(reason.length).toBeGreaterThan(10);
      // Fixed vocabulary only: no address, amount or balance can appear in a reason.
      expect(reason).not.toMatch(/\d{2,}|cloak_|0x/);
    }
    expect(cloakAccessReason('UNSUPPORTED_WALLET', false)).toMatch(/legacy and v0/);
    expect(cloakAccessReason('SIGN_IN', true)).toMatch(/^Entre na sua conta FloFi/);
  });
});
