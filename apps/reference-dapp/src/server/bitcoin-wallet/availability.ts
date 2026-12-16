// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: whether this deployment offers native BTC sending to the public — the operator's two switches (`GRYLOO_BITCOIN_TRANSFER=live`
 * and `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`, set on the web as on the flow runtime). Only public wording follows it; every
 * estimate, Review and signature is still gated by the flow runtime itself (and refused there when it is not enabled). Never a secret.
 */
export function bitcoinSendingPublic(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.GRYLOO_BITCOIN_TRANSFER === 'live' && env.GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED';
}
