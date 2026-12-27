// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext, useContext } from 'react';
import { useLocale } from '../i18n/locale';
import type { ApprovalOrigin } from '../platform/approve';
import type { ConversationPhase } from '../domain/conversation-lifecycle';
import styles from './automation-reference.module.css';

/** BUILD-FLOFI-PRODUCT-FIX-013 (KAN-146): the automation and the date the opened proposal came from; null for a workflow that came from no automation. */
export const AutomationOriginContext = createContext<ApprovalOrigin | null>(null);

/** A workflow with no Review to look at yet (not simulated, refused or expired: `READY_TO_REVIEW`) says nothing here; the footer names what stops it. */
const STATE: Readonly<Partial<Record<ConversationPhase, string>>> = {
  SIMULATING: 'Simulating…', REVIEW_AVAILABLE: 'Waiting for your review', AWAITING_WORKFLOW_CONFIRMATION: 'Waiting for your review', WORKFLOW_CONFIRMED: 'Ready to authorize',
  AWAITING_EXECUTION_CONFIRMATION: 'Ready to authorize', AWAITING_WALLET: 'Awaiting signature', EXECUTING: 'In progress', RECONCILING: 'In progress', UNCERTAIN: 'Checking status',
  COMPLETED: 'Completed', REFUNDED: 'Refunded', PARTIAL: 'Partially completed', FAILED: 'Failed' };

/** "27/12 12:00", "27 Dec 12:00" in English, on the automation's own clock, whose date it is. */
export function occurrenceDate({ dueAt, timezone }: Pick<ApprovalOrigin, 'dueAt' | 'timezone'>, language: string): string {
  try { return new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: timezone, day: '2-digit', month: language === 'PT' ? '2-digit' : 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(dueAt)).replace(',', ''); }
  catch { return dueAt.slice(0, 16).replace('T', ' '); }
}

/**
 * One line that names where this workflow came from: the automation, its network, what it does, its date and, beside the Canvas, where it stands. The plan card
 * says the state while the conversation is followed without the Canvas; the stage's own footer holds the one next action either way. No control, no authority.
 */
export function AutomationReference({ operation, network, phase, state, canvas = false }: { operation: string | null; network: string | null; phase: string | null; state: boolean; canvas?: boolean }) {
  const origin = useContext(AutomationOriginContext), { language, t } = useLocale();
  if (!origin) return null;
  const label = state ? STATE[phase as ConversationPhase] : undefined;
  return <p className={`${styles.reference} ${canvas ? styles.canvas : ''}`} data-automation-reference={canvas ? 'canvas' : 'chat'}>
    <strong>{origin.name}</strong>
    <span className={styles.what}>{[network, operation].filter(Boolean).join(' · ')}</span>
    <time dateTime={origin.dueAt}>{occurrenceDate(origin, language)}</time>
    {label && <span className={styles.state}>{t(label)}</span>}
  </p>;
}
