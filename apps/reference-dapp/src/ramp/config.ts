// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: every ramp provider is OFF unless this deployment turns it on, each with its own variable:
 *
 *   FLOFI_RAMP_PRIVY_MOONPAY   production | sandbox | disabled (default)
 *
 * A production deployment takes only `production`, and previews and local servers only `sandbox`, as for the payment providers. Any other combination leaves the provider off. Migration 0053 is applied by
 * its own command first, and the provider has its own configuration outside FloFi (docs/deploy/RAMP.md). No credential of a provider is read here or anywhere else in FloFi.
 */
import { deploymentEnvironment } from '../server/deployment.ts';
import { RAMP_PROVIDERS, type RampEnvironment, type RampProvider } from './providers.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type EnabledRamp = { readonly provider: RampProvider; readonly environment: RampEnvironment };
/** The providers this deployment turned on, each in the environment it may use here. */
export function enabledRamps(env: Env): readonly EnabledRamp[] {
  const allowed: RampEnvironment = deploymentEnvironment(env) === 'production' ? 'production' : 'sandbox';
  return RAMP_PROVIDERS.flatMap(provider => env[provider.flag]?.trim() === allowed ? [{ provider, environment: allowed }] : []);
}
/** Whether this deployment ever had one, also turned off again (`disabled`): nothing new starts, and what there is can still be seen, followed, pruned and told of in the privacy policy. */
export const rampsConfigured = (env: Env): boolean => RAMP_PROVIDERS.some(provider => Boolean(env[provider.flag]?.trim()));
