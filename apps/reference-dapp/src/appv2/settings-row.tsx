// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { ReactNode } from 'react';
import styles from './settings.module.css';

/** One line of a settings group: what it is, a short hint and its control. `labelId` names the row's label, for the control it labels (FRONTEND-UX-1). */
export function Row({ label, labelId, hint, children }: { label: ReactNode; labelId?: string; hint?: string | undefined; children?: ReactNode }) {
  return <div className={styles.row}><span className={styles.rowText}><span className={styles.rowLabel} id={labelId}>{label}</span>{hint && <span className={styles.rowHint}>{hint}</span>}</span>{children}</div>;
}
