// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-008 P06: the only non-sign-in messages FloFi Wallet may sign, and only where Cloak is offered (staging). FloFi Wallet
 * signs in the browser through Privy, which shows its confirmation screen for every signature (`showWalletUIs: true`); FloFi's server
 * sees the message text only, never the signature, so it never holds Cloak spending authority. No SDK import: these are pinned copies,
 * checked against the SDK by tests.
 */
export const CLOAK_ACCOUNT_MESSAGE_TEXT = 'Cloak shielded transfer key v1\n\nSigning this message derives your private Cloak receive address on this device. It does not approve a transaction and moves no funds.';
const CLOAK_PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A Cloak relay authentication preimage (SDK `buildRelayAuthPreimage`): header, path, program, nonce, issue time and the request
 * digest. Only a private send, withdrawal or swap request, for Cloak's program, issued now (the relay accepts it for 300 s).
 */
export function isCloakRelayAuthMessage(message: string, nowSeconds: number): boolean {
  const lines = message.split('\n');
  if (lines.length !== 6 || lines[0] !== 'CLOAK_RELAY_REQUEST_AUTH_V1' || !['/transact', '/transact_swap'].includes(lines[1]!) || lines[2] !== CLOAK_PROGRAM) return false;
  if (!UUID.test(lines[3]!) || !/^[1-9][0-9]{9}$/.test(lines[4]!) || !/^[0-9a-f]{64}$/.test(lines[5]!)) return false;
  const issued = Number(lines[4]);
  return issued >= nowSeconds - 120 && issued <= nowSeconds + 30;
}

export function isCloakWalletMessage(message: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return message === CLOAK_ACCOUNT_MESSAGE_TEXT || isCloakRelayAuthMessage(message, nowSeconds);
}
