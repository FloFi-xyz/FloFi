// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B01): which outside yield provider this deployment turned on, in one place. The provider's reader
 * (`defillama-yields.ts`) and the automation worker, which only asks whether a history exists, both read this rule. No host, request or import.
 *
 *   FLOFI_YIELD_PROVIDER      off (default) | defillama-free | defillama-pro. Any other value is off, with a code that says it is invalid
 *   FLOFI_DEFILLAMA_API_KEY   secret, for defillama-pro only
 */
type Env = Readonly<Record<string, string | undefined>>;
export type YieldProviderMode = 'off' | 'defillama-free' | 'defillama-pro';
export type YieldProviderOff = 'YIELD_PROVIDER_OFF' | 'YIELD_PROVIDER_INVALID' | 'YIELD_PROVIDER_KEY_MISSING';
export type YieldProviderConfig = { readonly mode: Exclude<YieldProviderMode, 'off'>; readonly key: string | null };
/** The configured provider, or the code that says why there is none. Never another mode guessed. */
export function yieldProviderConfig(env: Env): YieldProviderConfig | YieldProviderOff {
  const mode = env.FLOFI_YIELD_PROVIDER ?? '';
  if (mode === '' || mode === 'off') return 'YIELD_PROVIDER_OFF';
  if (mode === 'defillama-free') return { mode, key: null };
  if (mode !== 'defillama-pro') return 'YIELD_PROVIDER_INVALID';
  const key = env.FLOFI_DEFILLAMA_API_KEY ?? '';
  return /^[\x21-\x7e]{8,256}$/.test(key) ? { mode, key } : 'YIELD_PROVIDER_KEY_MISSING';
}
export const yieldProviderMode = (env: Env): YieldProviderMode => { const config = yieldProviderConfig(env); return typeof config === 'string' ? 'off' : config.mode; };
