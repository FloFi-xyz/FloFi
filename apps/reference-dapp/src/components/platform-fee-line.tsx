// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * The FloFi platform fee of a completed execution as ONE row of its result summary: "FloFi fee (0.80%)", the amount and "Collected", only once the
 * execution's own reconciled transaction proved the fee reached the treasury (the ledger is COLLECTED). BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001:
 * the fee was part of the transaction the owner signed; there is no Pay action and nothing to sign. Otherwise the row renders nothing.
 */
import { useLocale } from '../i18n/locale';
import { platformFeeDisclosure } from '../platform-fee/disclosure';
import { platformFeeExecutionOf } from '../domain/platform-fee-execution';
import { usePlatformFeeSettlement } from '../state/platform-fee-settlement';

export function PlatformFeeLine({ runKey }: { runKey: string | null }) {
  const { language } = useLocale();
  // A run key is a run id or a workflow run id; anything else (a mock or composition id the ledger cannot know) gets no row.
  const execution = runKey ? platformFeeExecutionOf(/^wfr_/.test(runKey) ? { workflowRunId: runKey } : { runId: runKey }) : null;
  const { status } = usePlatformFeeSettlement(execution);
  const ledger = status?.ledger;
  if (ledger?.state !== 'COLLECTED' || ledger.attention) return null;
  // What the verified collection transaction moved (never the accrued estimate), in the fee asset.
  const moved = (ledger.transactions as readonly { chainId?: unknown; address?: unknown; decimals?: unknown; amount?: unknown }[])
    .filter(t => typeof t.chainId === 'string' && typeof t.address === 'string' && typeof t.decimals === 'number' && typeof t.amount === 'string')
    .map(t => ({ chainId: t.chainId as string, address: t.address as string, decimals: t.decimals as number, principal: '0', fee: t.amount as string }));
  const disclosure = moved.length ? platformFeeDisclosure({ status: 'FEEABLE', lines: moved }, language, true) : null;
  if (!disclosure) return null;
  return <dl className="execution-receipt-facts" data-platform-fee="collected">
    <div><dt>{disclosure.label}</dt><dd>{disclosure.value} · {language === 'PT' ? 'Cobrada' : 'Collected'}</dd></div>
  </dl>;
}
