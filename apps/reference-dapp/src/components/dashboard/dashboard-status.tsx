// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { useLocale } from '../../i18n/locale';
import type { DashboardStatus } from '../../lib/dashboard/types';

// Presentation only: the existing projection remains the authority for status.
type HistoryStatus = DashboardStatus | 'Saved' | 'Execution recorded';
const tones = {
  Completed: 'complete',
  'Completed with attention': 'attention',
  'In progress': 'progress',
  'Needs attention': 'attention',
  'Partially completed': 'attention',
  Failed: 'failed',
  Unresolved: 'attention',
  'Transaction not submitted': 'neutral',
  'Not started': 'neutral',
  Saved: 'neutral',
  'Execution recorded': 'neutral',
  Canceled: 'neutral',
  Expired: 'neutral',
  Refunded: 'refund',
} as const satisfies Record<HistoryStatus, string>;
/** P0 approved UX (board 16 §5): each presentation tone on the Design System status pair it maps to. */
const TAG_TONE: Record<(typeof tones)[HistoryStatus], StatusTone> = { complete: 'success', attention: 'attention', progress: 'soon', failed: 'danger', neutral: 'neutral', refund: 'refund' };

export type StatusTone = 'neutral' | 'soon' | 'testing' | 'attention' | 'success' | 'danger' | 'refund';
/**
 * P0 approved UX (boards 09–15): a status tag. It is text on a quiet pill, never a control: no border, no pointer, no hover. "Coming soon"
 * (`soon`) and "In testing" (`testing`) replace any disabled button for something that does not exist yet.
 */
export function StatusTag({ tone = 'neutral', children }: { tone?: StatusTone; children: ReactNode }) {
  return <span className="ux-tag" data-tone={tone}>{children}</span>;
}

// KAN-31 (FIX-02): History's canonical "Expirado" (a record or workflow). The shared catalog keeps the gender-neutral "Expirou" that other
// surfaces use for feminine nouns (an automation, an authorization).
const HISTORY_PT: Partial<Record<HistoryStatus, string>> = { Expired: 'Expirado' };
/** One History status label for the list badge and the record page (KAN-31): the catalog's word, except History's own canonical forms. */
export function historyStatusLabel(status: HistoryStatus, language: string, tr: (key: string) => string): string {
  return language === 'PT' && HISTORY_PT[status] ? HISTORY_PT[status]! : tr(status);
}
export function DashboardStatusBadge({ status }: { status: HistoryStatus }) {
  const { t: tr, language } = useLocale();
  const tone = tones[status];
  const path = tone === 'progress' ? 'M7 3.5V7l2.5 1.5M13 7A6 6 0 1 1 1 7a6 6 0 0 1 12 0Z'
    : tone === 'attention' ? 'M7 1 13 12H1ZM7 5v3m0 2h.01'
    : tone === 'failed' ? 'm3 3 8 8m0-8-8 8' : tone === 'refund' ? 'M5 2 1.5 5.5 5 9m-3.5-3.5H9a3 3 0 0 1 0 6H7' : null;
  return <span className={`ux-tag dashboard-status dashboard-status-${tone}`} data-tone={TAG_TONE[tone]}>
    {path ? <svg className="dashboard-status-icon" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg>
      : <span className="dashboard-status-marker" aria-hidden="true"/>}{historyStatusLabel(status, language, tr)}
  </span>;
}
