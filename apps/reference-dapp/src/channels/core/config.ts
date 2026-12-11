// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: Channel Core configuration — server-only, never `NEXT_PUBLIC_*`. Any error disables every channel (fail
 * closed); nothing falls back to another secret or to defaults that would widen access.
 *
 *   FLOFI_CHANNEL_SECRET                    ≥ 32 chars, dedicated: refused when equal to API_AUTH_TOKEN, FLOFI_SESSION_SECRET,
 *                                           FLOFI_MCP_OAUTH_SECRET or any provider secret
 *   FLOFI_PUBLIC_ORIGIN                     the origin approval links point to (https; loopback http only off-hosting)
 *   FLOFI_CHANNEL_SUPPORT_CONTACT           the human escalation path shown in HELP (https URL or e-mail address), required
 *   FLOFI_CHANNEL_PRIVACY_URL               the privacy policy shown in HELP and at first contact (https), required
 *   FLOFI_CHANNEL_COPILOT                   enabled (default) | disabled — disabled = exact commands only, no model at all
 *   FLOFI_CHANNEL_SIMULATION                enabled (default) | disabled — the read-only preview before the approval link
 *   FLOFI_CHANNEL_LANGUAGE                  EN (default) | PT — reply language until the user's own language is known
 *   FLOFI_CHANNEL_HANDOFF_TEST_FUNDS        local engineering only: enabled (default) | disabled
 *   FLOFI_CHANNEL_HANDOFF_MAINNET_NETWORKS  local engineering only: mainnet ids for fixture policies; public handoffs always
 *                                           cover all registered mainnets, with test funds disabled
 *   FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256     optional: SHA-256 hex of the scheduler's bearer for `/api/channels/dispatch` (Vercel Cron:
 *                                           the digest of CRON_SECRET); without it the endpoint does not exist (404)
 *   FLOFI_CHANNEL_MODEL_BUDGET_HOURLY       BUILD-TELEGRAM-PUBLIC-001: interpreter (model) calls per hour across every conversation, channel and
 *   FLOFI_CHANNEL_MODEL_BUDGET_DAILY        instance (PostgreSQL windows; defaults 300 and 2000, 1–100000). Spent: exact commands only.
 *                                           BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: one allowance covers three provider rounds of an agent
 *                                           turn (what one interpretation could make); a longer turn spends one more per further three.
 *
 * None of this is financial authority. The channel's approval links carry none, and its policy only decides which proposals FloFi
 * will even hand to an owner for review.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { NETWORKS } from '../../engine/strategy-engine';
import { DESTINATION_ONLY_NETWORK_IDS, isDestinationOnlyNetwork, NETWORK_IDS, type NetworkId } from '../../engine/strategy-spec';
import { nativeSigningSwitch, type HandoffPolicy } from '../../platform/index.ts';
import { deploymentTenant, isHostedDeployment, publicOrigin } from '../../server/deployment.ts';
import { channelKeys, type ChannelKeys } from './crypto.ts';
import { scopeOfEnv } from '../../domain/network-scope';

type Env = Readonly<Record<string, string | undefined>>;
export type ChannelLanguage = 'EN' | 'PT';
export type ChannelCoreConfig = {
  readonly enabled: true; readonly tenantId: string; readonly origin: string; readonly keys: ChannelKeys; readonly policy: Extract<HandoffPolicy, { ok: true }>;
  readonly copilot: boolean; readonly simulation: boolean; readonly language: ChannelLanguage; readonly supportContact: string; readonly privacyUrl: string;
  readonly hosted: boolean;
  /** SHA-256 of the scheduler bearer for the dispatch endpoint; null = no endpoint. */
  readonly dispatchTokenDigest: Buffer | null;
  /** Global model-call budget (cost guard), shared by every instance through the store's fixed windows. */
  readonly modelBudget: { readonly hourly: number; readonly daily: number };
  /** BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: offer native wallet signing buttons on eligible approvals (`nativeSigningSwitch`: `FLOFI_NATIVE_SIGNING` unset, empty or `enabled`). */
  readonly nativeSigning?: boolean;
};
export type ChannelCoreConfigResult = ChannelCoreConfig | { readonly enabled: false; readonly code: 'CHANNEL_CONFIGURATION_INVALID'; readonly reason: string };

const invalid = (reason: string) => ({ enabled: false, code: 'CHANNEL_CONFIGURATION_INVALID', reason } as const);
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
/** Constant-time equality of two configured secrets (an unset one never matches). */
export const sameSecret = (a: string, b: string | undefined) => b !== undefined && b !== '' && timingSafeEqual(sha256(a), sha256(b));
const switchOf = (value: string | undefined, fallback: 'enabled' | 'disabled') => {
  const v = value === undefined || value === '' ? fallback : value;
  return v === 'enabled' ? true : v === 'disabled' ? false : null;
};

/** The exact origin FloFi is served from (the platform's `publicOrigin`): `https://host[:port]`, or loopback `http://` off-hosting only. */
export const channelPublicOrigin = publicOrigin;
/** The public product is mainnet-only and open to every user; engineering scope is never available when hosted. */
export const publicChannelProduct = (env: Env) => scopeOfEnv(env) === 'PUBLIC_MAINNET';
const httpsUrl = (raw: string | undefined) => {
  try { const url = new URL(raw ?? ''); return url.protocol === 'https:' && !url.username && !url.password && raw!.length <= 256 ? url.toString() : null; }
  catch { return null; }
};
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
/** A positive whole-number limit (1–100000), the fallback when unset, or null when malformed (the configuration is then invalid). */
export const limitOf = (value: string | undefined, fallback: number) => {
  const v = value === undefined || value.trim() === '' ? String(fallback) : value.trim();
  return /^[1-9][0-9]{0,5}$/.test(v) && Number(v) <= 100_000 ? Number(v) : null;
};

/** Public handoffs cover every registered mainnet; local engineering may select test-fund fixtures. Wallet authority is unchanged. */
export function readChannelHandoffPolicy(env: Env): Extract<HandoffPolicy, { ok: true }> | null {
  const testFunds = switchOf(env.FLOFI_CHANNEL_HANDOFF_TEST_FUNDS, 'enabled');
  if (testFunds === null) return null;
  const listed = (env.FLOFI_CHANNEL_HANDOFF_MAINNET_NETWORKS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  // Only mainnet networks may be listed (BTC-NATIVE-001: and the destination-only `bitcoin`); a test network here is a configuration mistake.
  if (!listed.every(n => isDestinationOnlyNetwork(n) || (NETWORK_IDS as readonly string[]).includes(n) && NETWORKS[n as NetworkId].class === 'MAINNET')) return null;
  // BTC-NATIVE-001: the same operational switch as MCP handoffs (`FLOFI_HANDOFF_BITCOIN`, default enabled); any other value is invalid (fail closed).
  const bitcoin = switchOf(env.FLOFI_HANDOFF_BITCOIN, 'enabled');
  if (bitcoin === null) return null;
  if (publicChannelProduct(env)) return { ok: true, testFunds: false,
    mainnetNetworks: Object.freeze(NETWORK_IDS.filter(n => NETWORKS[n].class === 'MAINNET')),
    destinationOnly: Object.freeze(bitcoin ? [...DESTINATION_ONLY_NETWORK_IDS] : []) };
  return { ok: true, testFunds, mainnetNetworks: Object.freeze([...new Set(listed.filter(n => !isDestinationOnlyNetwork(n)) as NetworkId[])]),
    destinationOnly: Object.freeze(bitcoin ? [...new Set(listed.filter(isDestinationOnlyNetwork))] : []) };
}

/** Channel Core's configuration. `providerSecrets` are the enabled adapters' own secrets, which the channel secret must differ from. */
export function readChannelCoreConfig(env: Env, providerSecrets: readonly string[] = []): ChannelCoreConfigResult {
  let tenantId: string;
  try { tenantId = deploymentTenant(env); } catch { return invalid('TENANT'); }
  const origin = channelPublicOrigin(env);
  if (!origin) return invalid('FLOFI_PUBLIC_ORIGIN');
  const secret = env.FLOFI_CHANNEL_SECRET ?? '';
  if (secret.length < 32 || secret.length > 512) return invalid('FLOFI_CHANNEL_SECRET');
  if (['API_AUTH_TOKEN', 'FLOFI_SESSION_SECRET', 'FLOFI_MCP_OAUTH_SECRET'].some(name => sameSecret(secret, env[name])) || providerSecrets.some(p => sameSecret(secret, p)))
    return invalid('FLOFI_CHANNEL_SECRET_REUSED');
  const support = (env.FLOFI_CHANNEL_SUPPORT_CONTACT ?? '').trim(), supportContact = EMAIL.test(support) ? support : httpsUrl(support);
  if (!supportContact) return invalid('FLOFI_CHANNEL_SUPPORT_CONTACT');
  const privacyUrl = httpsUrl(env.FLOFI_CHANNEL_PRIVACY_URL);
  if (!privacyUrl) return invalid('FLOFI_CHANNEL_PRIVACY_URL');
  const copilot = switchOf(env.FLOFI_CHANNEL_COPILOT, 'enabled'), simulation = switchOf(env.FLOFI_CHANNEL_SIMULATION, 'enabled');
  if (copilot === null) return invalid('FLOFI_CHANNEL_COPILOT');
  if (simulation === null) return invalid('FLOFI_CHANNEL_SIMULATION');
  const language = env.FLOFI_CHANNEL_LANGUAGE === undefined || env.FLOFI_CHANNEL_LANGUAGE === '' ? 'EN' : env.FLOFI_CHANNEL_LANGUAGE;
  if (language !== 'EN' && language !== 'PT') return invalid('FLOFI_CHANNEL_LANGUAGE');
  const policy = readChannelHandoffPolicy(env);
  if (!policy) return invalid('FLOFI_CHANNEL_HANDOFF_POLICY');
  const dispatch = (env.FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256 ?? '').trim().toLowerCase();
  if (dispatch !== '' && !/^[0-9a-f]{64}$/.test(dispatch)) return invalid('FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256');
  const hourly = limitOf(env.FLOFI_CHANNEL_MODEL_BUDGET_HOURLY, 300), daily = limitOf(env.FLOFI_CHANNEL_MODEL_BUDGET_DAILY, 2_000);
  if (hourly === null) return invalid('FLOFI_CHANNEL_MODEL_BUDGET_HOURLY');
  if (daily === null || daily < hourly) return invalid('FLOFI_CHANNEL_MODEL_BUDGET_DAILY');
  return Object.freeze({ enabled: true, tenantId, origin, keys: channelKeys(secret), policy, copilot, simulation, language, supportContact, privacyUrl,
    hosted: isHostedDeployment(env), dispatchTokenDigest: dispatch === '' ? null : Buffer.from(dispatch, 'hex'), modelBudget: Object.freeze({ hourly, daily }),
    // Not during the Flight beta: a conversation carries no FloFi account session, which every owner flow call then needs (the Authorize link stays).
    nativeSigning: nativeSigningSwitch(env) && (env.FLOFI_BETA_ACCESS === undefined || env.FLOFI_BETA_ACCESS === 'open') });
}
