// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02): where a person stands on the way to their private balance, with one next step.
 *
 * Every private surface (the home screen's privacy icon, the Canvas's private workflow, Portfolio's private balance and the chat's private card)
 * reads the same answer, so the reason and the action are the same sentence everywhere. This is presentation only: it never grants access. The
 * private account itself is still offered only by `useCloakEligibility`, and every operation still checks the wallet with `privacyWalletMode`.
 * No SDK import (safe in every build).
 */
export type CloakAccessState =
  | 'CHECKING' | 'SIGN_IN' | 'CONNECT_SOLANA' | 'WRONG_NETWORK' | 'RECONNECT_WALLET' | 'UNSUPPORTED_WALLET' | 'OTHER_PROFILE'
  | 'UNAVAILABLE' | 'LOCKED' | 'UNLOCKED';

export type CloakAccessInputs = {
  /** The FloFi account: true signed in, false signed out, null while it is still being read. */
  readonly signedIn: boolean | null;
  /** The signed-in profile's conversation scope (the private account is bound to it). */
  readonly scope: string | null;
  /** A remembered Solana wallet is still reconnecting silently. */
  readonly restoring: boolean;
  /** The Solana wallet session, and what `privacyWalletIssue` says about it (null: compatible). */
  readonly wallet: { readonly issue: 'NETWORK' | 'INACTIVE' | 'CAPABILITY' | null } | null;
  /** This browser's unlocked private account belongs to another FloFi profile (it is locked, never shown). */
  readonly otherProfile: boolean;
  /** The private account's own state (`useCloak`). */
  readonly cloak: { readonly status: 'locked' | 'unlocking' | 'ready' | 'refreshing' | 'failed'; readonly code: string | null; readonly mine: boolean };
};

/** Codes that mean Cloak itself cannot be reached right now (not something the person did). */
const UNAVAILABLE = new Set(['CLOAK_UNAVAILABLE', 'CLOAK_RPC_UNAVAILABLE', 'CLOAK_EXECUTION_UNAVAILABLE', 'CLOAK_STORAGE_UNAVAILABLE', 'CLOAK_STATE_UNAVAILABLE',
  'CLOAK_NETWORK_MISMATCH', 'CLOAK_POOL_MISMATCH', 'CLOAK_SDK_MISMATCH', 'PRIVACY_DURABLE_STORAGE_UNAVAILABLE']);

export function cloakAccessState(input: CloakAccessInputs): CloakAccessState {
  if (input.signedIn === null) return 'CHECKING';
  if (!input.signedIn || !input.scope) return 'SIGN_IN';
  if (!input.wallet) return input.restoring ? 'CHECKING' : 'CONNECT_SOLANA';
  if (input.wallet.issue === 'NETWORK') return 'WRONG_NETWORK';
  if (input.wallet.issue === 'INACTIVE') return 'RECONNECT_WALLET';
  if (input.wallet.issue === 'CAPABILITY') return 'UNSUPPORTED_WALLET';
  if (input.otherProfile) return 'OTHER_PROFILE';
  const { status, code, mine } = input.cloak;
  if (status === 'failed' && code && UNAVAILABLE.has(code)) return 'UNAVAILABLE';
  return mine && (status === 'ready' || status === 'refreshing') ? 'UNLOCKED' : 'LOCKED';
}

/** The action a state offers. None of them signs, unlocks or moves funds: each opens a step the person then takes. */
export type CloakAccessAction = 'SIGN_IN' | 'CONNECT_SOLANA' | 'SWITCH_NETWORK' | 'RECONNECT_WALLET' | 'CHOOSE_WALLET' | 'UNLOCK' | 'RETRY' | null;
const ACTION: Readonly<Record<CloakAccessState, CloakAccessAction>> = {
  CHECKING: null, SIGN_IN: 'SIGN_IN', CONNECT_SOLANA: 'CONNECT_SOLANA', WRONG_NETWORK: 'SWITCH_NETWORK', RECONNECT_WALLET: 'RECONNECT_WALLET',
  UNSUPPORTED_WALLET: 'CHOOSE_WALLET', OTHER_PROFILE: null, UNAVAILABLE: 'RETRY', LOCKED: 'UNLOCK', UNLOCKED: null,
};
export const cloakAccessAction = (state: CloakAccessState): CloakAccessAction => ACTION[state];

/** One reason per state, in English and Portuguese. Fixed vocabulary only: no address, amount or balance. */
export function cloakAccessReason(state: CloakAccessState, pt: boolean): string {
  switch (state) {
    case 'CHECKING': return pt ? 'Verificando sua conta e sua carteira…' : 'Checking your account and wallet…';
    case 'SIGN_IN': return pt ? 'Entre na sua conta FloFi para usar o saldo privado.' : 'Sign in to your FloFi account to use your private balance.';
    case 'CONNECT_SOLANA': return pt ? 'Conecte uma carteira Solana para usar o saldo privado.' : 'Connect a Solana wallet to use your private balance.';
    case 'WRONG_NETWORK': return pt ? 'O saldo privado funciona só na Solana Mainnet. Conecte a carteira na Mainnet.' : 'Your private balance works on Solana Mainnet only. Connect your wallet on Mainnet.';
    case 'RECONNECT_WALLET': return pt ? 'A carteira não informa mais esta conta para o FloFi (ela mudou de conta, bloqueou ou desconectou). Conecte a carteira de novo.'
      : 'Your wallet no longer reports this account to FloFi (it switched accounts, locked or disconnected). Connect your wallet again.';
    case 'UNSUPPORTED_WALLET': return pt ? 'Esta carteira não oferece o que o saldo privado exige: uma conta conectada, assinatura de mensagens e assinatura de transações Solana (legacy e v0). Use outra carteira Solana.'
      : 'This wallet does not offer what the private balance needs: one connected account, message signing and Solana transaction signing (legacy and v0). Use another Solana wallet.';
    case 'OTHER_PROFILE': return pt ? 'A conta privada aberta neste navegador pertence a outro perfil FloFi. Ela foi bloqueada.' : 'The private account open in this browser belongs to another FloFi profile. It was locked.';
    case 'UNAVAILABLE': return pt ? 'O saldo privado está indisponível no momento. Nenhuma operação foi criada.' : 'Your private balance is unavailable right now. No operation was created.';
    case 'LOCKED': return pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.'
      : 'Unlock the private account: the wallet signs the same message twice. No funds move.';
    case 'UNLOCKED': return pt ? 'Conta privada desbloqueada.' : 'Private account unlocked.';
  }
}
