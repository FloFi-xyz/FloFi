// SPDX-License-Identifier: AGPL-3.0-only
import { BITCOIN_ADDRESS_TYPES, BITCOIN_CORE_DUST_SATOSHIS } from '@defi-workflow-engine/workflow-contracts';

export const isBitcoinQuotePolicyRefusal = (code: string) => code === 'RELAY_AMOUNT_TOO_LOW'
  || BITCOIN_ADDRESS_TYPES.some(type => code === `RELAY_BITCOIN_DUST_${type}`);

/** The provider's own answer that it does not carry this bridge now: the reason a person needs, instead of "the quote moved". */
export const isProviderRouteRefusal = (code: string) => isBitcoinQuotePolicyRefusal(code) || /^(?:RELAY|MAYAN|LIFI|ACROSS|LAYERZERO)_(?:NO_ROUTE|AMOUNT_TOO_LOW|AMOUNT_TOO_HIGH|INSUFFICIENT_LIQUIDITY)$/.test(code);

/** Shared safe messages: technical codes stay available separately for support. */
export function bridgeFailureMessage(code: string): string | null {
  if (/^ROUTER_(?:UNEXPECTED_CONTRACT|CONTRACT_CODE_MISSING|DEPLOYMENT_MISMATCH)$/.test(code))
    return 'The bridge provider could not be verified. Nothing was sent. Try again later.';
  if (code === 'UNIVERSAL_UNEXPECTED_CONTRACT') return 'The bridge provider could not be verified. Nothing was sent. Try again later.';
  if (code === 'UNIVERSAL_PROVIDER_TIMEOUT' || /_HTTP_(408|504)$/.test(code)) return 'The bridge provider did not respond in time. Try again in a moment.';
  if (code === 'UNIVERSAL_PROVIDER_RESPONSE_INVALID' || code === 'UNIVERSAL_PROVIDER_RESPONSE_TOO_LARGE' || code === 'RELAY_RESPONSE_INVALID') return 'The bridge provider returned an invalid response. Try again later.';
  if (code === 'ROUTER_SIMULATION_DEPOSIT_REVERTED' || code === 'UNIVERSAL_SIMULATION_DEPOSIT_REVERTED' || code === 'UNIVERSAL_SIMULATION_UNWRAP_REVERTED') return 'The network rejected the bridge transaction during simulation. Nothing was sent.';
  if (code === 'UNIVERSAL_INSUFFICIENT_GAS' || code === 'UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES') return 'Your source wallet needs more native currency for the network fee.';
  if (code === 'UNIVERSAL_INSUFFICIENT_NATIVE' || code === 'UNIVERSAL_INSUFFICIENT_TOKEN') return 'Your source wallet does not hold enough of the asset to bridge this amount.';
  if (code === 'ACROSS_EXECUTES_ON_CERTIFIED_ROUTER' || code === 'ACROSS_NETWORK_UNSUPPORTED') return 'Across cannot execute this bridge through the Universal Router.';
  if (code === 'UNIVERSAL_SERVICE_UNAVAILABLE' || code === 'UNIVERSAL_OPERATION_FAILED') return 'FloFi could not complete the bridge request. Try again later.';
  const script = BITCOIN_ADDRESS_TYPES.find(type => code === `RELAY_BITCOIN_DUST_${type}`);
  if (script) return `The estimated Bitcoin output is below the standard relay minimum of ${BITCOIN_CORE_DUST_SATOSHIS[script]} satoshis for this address type.`;
  if (code.endsWith('_AMOUNT_TOO_LOW')) return 'The amount is below the provider minimum. Choose a larger amount.';
  if (code.endsWith('_AMOUNT_TOO_HIGH')) return 'The amount is above the provider maximum. Choose a smaller amount.';
  if (code.endsWith('_INSUFFICIENT_LIQUIDITY')) return 'The provider has insufficient liquidity for these assets and this amount. Try again later.';
  if (code.endsWith('_NO_ROUTE')) return 'The provider has no route for the requested networks and assets right now.';
  if (/_(HTTP_\d+|RATE_LIMITED|UNAVAILABLE|RESPONSE_INVALID|RESPONSE_TOO_LARGE)$/.test(code)) return 'The provider or network service is unavailable. Try again shortly.';
  if (/_(REQUIRES_CERTIFIED_ROUTER_VALIDATION)$/.test(code)) return 'This quote needs transaction validation through the certified Router before execution.';
  if (code === 'ROUTER_SIMULATION_APPROVAL_REVERTED' || code === 'UNIVERSAL_SIMULATION_APPROVAL_REVERTED') return 'The source token approval reverted during simulation. Nothing was signed.';
  if (code === 'UNIVERSAL_SIMULATION_INVALID') return 'The network returned an invalid simulation response. Nothing was signed. Try another network service.';
  if (code === 'RELAY_ORDER_REFUND_RECIPIENT_UNEXPECTED') return 'Relay returned incompatible refund terms. No bridge was signed. Keep completed steps and review only the remaining steps.';
  if (/^RELAY_.*(MISMATCH|INVALID|UNEXPECTED)$/.test(code)) return 'The provider quote does not match the requested bridge or its verified transaction. Nothing was signed.';
  if (/^(RELAY_.*UNSUPPORTED|LIFI_.*NOT_IMPLEMENTED|MAYAN_.*NOT_VERIFIED|ACROSS_.*ONLY)$/.test(code)) return 'A quote may be available, but FloFi cannot yet verify this provider transaction for execution.';
  return null;
}
