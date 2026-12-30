// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments are OFF unless this deployment turns them on, on the API (or the embedded web server) and on the worker, with the same key:
 *
 *   FLOFI_SCHEDULED_PAYMENTS       enabled | disabled (default)
 *   FLOFI_SCHEDULED_PAYMENTS_KEY   32 random bytes, base64: what signed payments are stored under
 *   GRYLOO_SOLANA_RPC_URL          the deployment's own Solana RPC (https). There is no public one to fall back to: a payment that is due should not depend on it
 *
 * Migration 0052 is applied by its own command first. New scheduling requires all of these and a healthy worker. Owner recovery remains separate.
 * FLOFI_SCHEDULED_PAYMENTS_TEST_RPC: a loopback RPC double for the closed browser suites, refused on every hosted deployment.
 */
import { isHostedDeployment } from '../server/deployment.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type ScheduledPaymentsConfig = { readonly enabled: true; readonly key: Uint8Array; readonly rpc: string; readonly mocked: boolean }
  | { readonly enabled: false; readonly code: 'SCHEDULED_PAYMENTS_NOT_ENABLED' | 'SCHEDULED_PAYMENTS_CONFIGURATION_INVALID'; readonly reason: string | null };
export function readScheduledPaymentsConfig(env: Env): ScheduledPaymentsConfig {
  const off = (reason: string | null) => ({ enabled: false as const, code: reason ? 'SCHEDULED_PAYMENTS_CONFIGURATION_INVALID' as const : 'SCHEDULED_PAYMENTS_NOT_ENABLED' as const, reason });
  const flag = env.FLOFI_SCHEDULED_PAYMENTS?.trim();
  if (!flag || flag === 'disabled') return off(null);
  if (flag !== 'enabled') return off('FLOFI_SCHEDULED_PAYMENTS');
  const encoded = env.FLOFI_SCHEDULED_PAYMENTS_KEY?.trim() ?? '', key = Buffer.from(encoded, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded) || key.length !== 32 || new Set(key).size < 8) return off('FLOFI_SCHEDULED_PAYMENTS_KEY');
  const network = recoveryNetwork(env);
  return network ? { enabled: true, key, ...network } : off(env.FLOFI_SCHEDULED_PAYMENTS_TEST_RPC ? 'FLOFI_SCHEDULED_PAYMENTS_TEST_RPC' : 'GRYLOO_SOLANA_RPC_URL');
}

/** A withdrawal needs a Solana connection, never the vault or the scheduling flag. */
export function recoveryNetwork(env: Env) {
  const url = (value: string | undefined) => { try { return new URL(value ?? ''); } catch { return null; } }, test = env.FLOFI_SCHEDULED_PAYMENTS_TEST_RPC;
  if (test) {
    const at = url(test);
    return !isHostedDeployment(env) && at?.protocol === 'http:' && at.hostname === '127.0.0.1' ? { rpc: at.toString(), mocked: true } : null;
  }
  const at = url(env.GRYLOO_SOLANA_RPC_URL);
  return at?.protocol === 'https:' && !at.username && !at.password ? { rpc: at.toString(), mocked: false } : null;
}
