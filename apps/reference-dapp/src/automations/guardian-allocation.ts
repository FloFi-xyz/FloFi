// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05): what one check of an allocation Guardian reads. Read-only: it proposes, prepares and moves nothing, and it asks no model.
 *
 * Each wallet of the scope is read by itself through the snapshot every Guardian of it shares (`condition-observer.ts`), and measured together by the one arithmetic of the chat (`domain/portfolio-allocation.ts`). Whether
 * its account still holds each wallet is asked before anything is read (`evaluator.ts`).
 *
 * The drift is a share of everything available, so a part that is missing makes every share another number. One wallet that did not answer, one network, one balance without a price: the comparison is UNKNOWN, with the
 * reason, and nobody is told anything. Nothing here is a figure of a wallet its owner did not name.
 */
import { measureAllocation, type AllocationGap } from '../domain/portfolio-allocation.ts';
import { planRebalance } from '../domain/portfolio-rebalance.ts';
import { centsText } from '../domain/portfolio-intelligence.ts';
import { failed, reading, PORTFOLIO_SOURCE, type ReadSources } from './condition-observer.ts';
import { leavesOf, type Reading } from './expression.ts';
import { allocationWords, PORTFOLIO_TARGET, type AllocationSwaps, type GuardianObserved, type GuardianObserver } from './guardian.ts';

const GAP_CODES: Readonly<Record<AllocationGap, string>> = { BALANCE_WITHOUT_PRICE: 'PORTFOLIO_PARTIAL', NETWORK_NOT_READ: 'PORTFOLIO_NETWORK_UNAVAILABLE', TOKENS_NOT_READ: 'PORTFOLIO_PARTIAL' };
export async function allocationGuardian({ guardian, now }: Parameters<GuardianObserver['observe']>[0], sources: ReadSources): Promise<GuardianObserved> {
  const { scope } = guardian;
  if (scope.kind !== 'PORTFOLIO') return { scan: 'UNAVAILABLE', code: 'GUARDIAN_SCOPE_INVALID', targets: [] };
  const reads = await Promise.all(scope.wallets.map(wallet => sources.snapshot(wallet, now))), missing = reads.find(read => !read.ok);
  if (missing && !missing.ok) return { scan: 'UNAVAILABLE', code: missing.code, targets: [], ...missing.code === 'PORTFOLIO_BUSY' ? { busy: true as const } : {} };
  const measured = measureAllocation(reads.flatMap(read => read.ok ? [read.snapshot] : []), scope.target, { only: scope.only }), [gap] = measured.gaps, code = gap ? GAP_CODES[gap] : null;
  const drift: Reading = code ? failed(code) : measured.drift === null ? failed('ALLOCATION_EMPTY') : reading(measured.drift, measured.observedAt, PORTFOLIO_SOURCE, measured.mocked);
  const plan = code ? null : planRebalance(measured), swaps = (plan?.places ?? []).flatMap(({ wallet, network, swaps: made, cents }): readonly AllocationSwaps[] => wallet.namespace === 'bip122' ? []
    : [{ wallet: { namespace: wallet.namespace, address: wallet.address }, network, usd: centsText(cents), label: made.map(({ from, to }) => `${from.symbol} → ${to.symbol}`).join(', '), swaps: made.map(({ from, to, units }) => ({ sell: from.key, buy: to.key, units: units.toString() })) }]);
  return { scan: code ? 'PARTIAL' : 'COMPLETE', code, swaps, targets: [{ state: 'OPEN', subject: { key: PORTFOLIO_TARGET, label: allocationWords(scope.target, 'EN'), network: PORTFOLIO_TARGET, protocol: null, positionId: null, asset: null, symbol: measured.farthest },
    readings: new Map(leavesOf(guardian.expression.root).map(leaf => [leaf.id, drift])) }] };
}
