// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): FloFi Wallet's own Wallet Standard adapter in private mode (the twin of metamask-wallet-standard.test.ts).
 * It signs Cloak's messages and nothing else there, and what it refuses before Privy is asked reaches the person with its own meaning. Privy is the
 * `request` double; no network, browser storage or real wallet is used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { connectSolanaWallet, registerSolanaWallet } from '../wallet/solana-wallet';
import { createFloFiSolanaWallet, FLOFI_WALLET_NAME } from '../wallet/flofi-solana-wallet';
import { CLOAK_ACCOUNT_MESSAGE_TEXT } from '../domain/cloak-wallet-messages';
import { failure, failureStage } from '../appv2/private-balance';
import { unlockCloakAccount } from './account';
import { privacyWalletMode } from './vault';

const SCOPE = 's'.repeat(32);
vi.mock('./session', () => ({ currentPrivacyScope: async () => 's'.repeat(32) }));
vi.mock('../app/cloak-quote-action', () => ({ cloakSwapQuote: vi.fn() }));
vi.mock('../app/cloak-journal-action', () => ({ cloakJournal: async () => ({ ok: true, value: false }) }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: vi.fn() }));
vi.mock('./vault', async importOriginal => ({ ...await importOriginal<typeof import('./vault')>(), openPrivateVault: async () => {
  const data = new Map<string, string>();
  return { putManyNew: async (entries: { key: string; value: string }[]) => { for (const entry of entries) data.set(entry.key, entry.value); }, get: async (key: string) => data.get(key) ?? null };
} }));
vi.mock('./journal', async importOriginal => ({ ...await importOriginal<typeof import('./journal')>(), openJournalStore: async () => {
  const data = new Map<string, string>();
  return { get: async (key: string) => data.get(key) ?? null, add: async (key: string, value: string) => { data.set(key, value); }, put: async (key: string, value: string) => { data.set(key, value); },
    delete: async (keys: readonly string[]) => { for (const key of keys) data.delete(key); }, keys: async (prefix: string) => [...data.keys()].filter(key => key.startsWith(prefix)) };
} }));

const cleanup: (() => void)[] = [];
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('location', { origin: 'https://flofi.test' }); });
afterEach(() => { cleanup.splice(0).forEach(stop => stop()); vi.unstubAllGlobals(); });

/** The account's own FloFi Wallet, connected; `answer` is what Privy does with each request (the wallet's real signature by default). */
async function connected(answer?: (count: number) => void) {
  const key = createMockedSolanaWallet();
  const request = vi.fn(async (input: { op: string; message?: string }) => {
    answer?.(request.mock.calls.length);
    return { signature: Buffer.from(key.signMessage(new TextEncoder().encode(input.message))).toString('hex') };
  });
  const wallet = createFloFiSolanaWallet(key.owner, FLOFI_WALLET_NAME, { request: request as never });
  cleanup.push(registerSolanaWallet(wallet));
  return { key, request, session: await connectSolanaWallet(FLOFI_WALLET_NAME) };
}
const unlock = (session: Awaited<ReturnType<typeof connected>>['session']) => unlockCloakAccount(session, SCOPE, new AbortController().signal);

describe('FloFi Wallet in private mode', () => {
  it('stays message-only for Cloak whatever transaction versions its general adapter declares', async () => {
    const { session } = await connected();
    expect((session.wallet.features['solana:signTransaction'] as { supportedTransactionVersions: unknown[] }).supportedTransactionVersions).toContain(0);
    expect(privacyWalletMode(session)).toBe('messages');
  });

  it('unlocks with the same account message signed twice, and nothing else', async () => {
    const { key, request, session } = await connected();
    const account = await unlock(session);
    expect(account).toMatchObject({ address: key.owner, accountId: SCOPE, journalMode: 'device' });
    expect(request.mock.calls.map(([input]) => input)).toEqual(Array(2).fill({ op: 'solana_sign_message', address: key.owner, message: CLOAK_ACCOUNT_MESSAGE_TEXT }));
    account.lock();
  });

  it('keeps FloFi Wallet\'s own refusal as the reason, whichever of the two signatures it stops, and never calls an unknown outcome a refusal', async () => {
    for (const [thrown, code] of [['FLOFI_WALLET_NOT_READY', 'FLOFI_WALLET_NOT_READY'], ['FLOFI_WALLET_SIGN_IN_REQUIRED', 'FLOFI_WALLET_SIGN_IN_REQUIRED'],
      ['FLOFI_WALLET_ACCOUNT_REQUIRED', 'FLOFI_WALLET_ACCOUNT_REQUIRED'], ['FLOFI_WALLET_ACCOUNT_MISMATCH', 'FLOFI_WALLET_ACCOUNT_MISMATCH'],
      ['FLOFI_WALLET_MESSAGE_UNSUPPORTED', 'FLOFI_WALLET_MESSAGE_UNSUPPORTED'], ['FLOFI_WALLET_REJECTED', 'CLOAK_SIGNATURE_REJECTED'],
      ['FLOFI_WALLET_SIGNATURE_UNKNOWN', 'CLOAK_SIGNATURE_FAILED'], ['iframe error', 'CLOAK_SIGNATURE_FAILED']] as const) for (const at of [1, 2]) {
      const { request, session } = await connected(count => { if (count === at) throw new Error(thrown); });
      await expect(unlock(session)).rejects.toThrow(new RegExp('^' + code + '$'));
      expect(request).toHaveBeenCalledTimes(at);
      cleanup.splice(0).forEach(stop => stop());
    }
  });

  it('says each refusal in one of the product\'s own sentences, in English and Portuguese', () => {
    for (const [code, english, portuguese] of [
      ['FLOFI_WALLET_NOT_READY', 'Your FloFi wallet is still loading in this page. Try again in a moment.', 'Sua carteira FloFi ainda está carregando nesta página. Tente novamente em instantes.'],
      ['FLOFI_WALLET_SIGN_IN_REQUIRED', 'Sign in to FloFi again in this browser to use your FloFi wallet. Nothing was signed.', 'Entre no FloFi de novo neste navegador para usar sua carteira FloFi. Nada foi assinado.'],
      ['FLOFI_WALLET_ACCOUNT_REQUIRED', 'Sign in to your FloFi account to use FloFi Wallet.', 'Entre na sua conta FloFi para usar a FloFi Wallet.'],
      ['FLOFI_WALLET_ACCOUNT_MISMATCH', 'This address is not a FloFi Wallet of the FloFi account you are signed in to.', 'Este endereço não é uma FloFi Wallet da conta FloFi em que você entrou.'],
      ['FLOFI_WALLET_RATE_LIMITED', 'Too many reviews in a short time. Wait a few minutes and review again.', 'Revisões demais em pouco tempo. Aguarde alguns minutos e revise de novo.'],
      // Private mode itself is not served for this session: never "FloFi Wallet signs only sign-in messages".
      ['FLOFI_WALLET_MESSAGE_UNSUPPORTED', failure('CLOAK_UNAVAILABLE', false), failure('CLOAK_UNAVAILABLE', true)],
    ] as const) {
      expect([failure(code, false), failure(code, true)]).toEqual([english, portuguese]);
      expect(failureStage(code)).toEqual(['Wallet signature', 'Assinatura da carteira']);
    }
  });
});
