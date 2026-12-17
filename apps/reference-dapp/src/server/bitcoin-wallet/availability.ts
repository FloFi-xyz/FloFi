// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: whether this deployment offers native BTC sending to the public — the operator's two switches (`GRYLOO_BITCOIN_TRANSFER=live`
 * and `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, set on the web as on the flow runtime). Only public wording follows it; every
 * estimate, Review and signature is still gated by the flow runtime itself (and refused there when it is not enabled). Never a secret.
 */
export function bitcoinSendingPublic(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.GRYLOO_BITCOIN_TRANSFER === 'live' && env.GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED';
}
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: the Bitcoin-origin activation switch (`GRYLOO_BITCOIN_ORIGIN_BRIDGE=enabled`, default off). Purpose: Relay bridges FROM
 * native BTC add a provider leg (quote, order, settlement) to the native BTC transfer the switches above already allow, so the operator turns it on
 * separately after reviewing it. Scope: the flow runtime's `bridge*` methods (quote, Simulate, Review, owner execution of the deposit, observation) and
 * the public wording of Bitcoin-origin bridges. Owner execution of the deposit still needs the native BTC transfer switches. Never a secret.
 */
export function bitcoinOriginBridgeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.GRYLOO_BITCOIN_ORIGIN_BRIDGE === 'enabled';
}
/** Whether Bitcoin-origin bridges are offered to the public: the activation switch and native BTC sending. */
export function bitcoinOriginBridgePublic(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return bitcoinOriginBridgeEnabled(env) && bitcoinSendingPublic(env);
}
