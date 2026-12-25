// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the facts of the server that operates workflow runs, as another process of the same deployment reads them (`SEQUENCES_HEADER`). They decide only what a
 * proposal is offered as: every step is gated again where it runs, and a delegated run is never described, because an automation's occurrence is confirmed by its owner each time.
 */
import type { SequenceFacts } from '../mcp/runtime.ts';
import type { UserFundedFacts } from './execution-groups.ts';

const NONE: SequenceFacts = Object.freeze({ enabled: false, delegation: null, userFunded: null });
const MAX_BYTES = 8_192;
const LISTS = ['chains', 'bundlerChains', 'bridgeRoutes', 'tokenGasChains', 'firstUseChains', 'gaslessSwapChains'] as const, FLAGS = ['enabled', 'solanaNonceAccounts', 'koraTokenGas', 'stepFee'] as const;
const NAME = /^[A-Za-z0-9:>._-]{1,120}$/, CODE = /^[A-Z][A-Z0-9_]{2,80}$/;

export const sequencesHeader = (facts: SequenceFacts): string => JSON.stringify({ enabled: facts.enabled, userFunded: facts.userFunded ?? null });
/** Closed: an unknown key, a wrong type or anything too long is a deployment that runs nothing. */
export function readSequencesHeader(raw: unknown): SequenceFacts {
  if (typeof raw !== 'string' || raw.length > MAX_BYTES) return NONE;
  let value: Record<string, unknown>;
  try { value = JSON.parse(raw) as Record<string, unknown>; } catch { return NONE; }
  if (!value || typeof value !== 'object' || value.enabled !== true || Object.keys(value).some(key => key !== 'enabled' && key !== 'userFunded')) return NONE;
  const userFunded = value.userFunded === null ? null : userFundedOf(value.userFunded);
  return userFunded === undefined ? NONE : { enabled: true, delegation: null, userFunded };
}
function userFundedOf(raw: unknown): UserFundedFacts | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>, known: readonly string[] = [...LISTS, ...FLAGS, 'code'];
  const ok = Object.keys(value).every(key => known.includes(key)) && LISTS.every(key => value[key] === undefined || Array.isArray(value[key]) && value[key].length <= 200 && value[key].every(item => typeof item === 'string' && NAME.test(item)))
    && FLAGS.every(key => value[key] === undefined || typeof value[key] === 'boolean') && (value.code === undefined || value.code === null || typeof value.code === 'string' && CODE.test(value.code))
    && typeof value.enabled === 'boolean' && typeof value.solanaNonceAccounts === 'boolean' && Array.isArray(value.chains) && Array.isArray(value.bundlerChains);
  return ok ? { ...value, code: value.code ?? null } as unknown as UserFundedFacts : undefined;
}
