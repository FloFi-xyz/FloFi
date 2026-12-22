// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useRef } from 'react';
import { useReactFlow, useStore, type ReactFlowState } from '@xyflow/react';
import { useLocale } from '../i18n/locale';
import { AUTOMATION_CARD_ID } from '../domain/canvas-automation';
import { Icon, paths } from './icons';
import styles from './private-entry.module.css';

/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P04): the clock beside the Canvas's ghost. It opens the one Automation card "Add step" adds (`add` is the same action)
 * and brings it into view; with the card already on the Canvas it only brings that card into view, so there is never a second one. It owns no
 * automation: nothing is created, scheduled or signed here. Rendered inside the Canvas, where React Flow's viewport is read.
 */
export function AutomationShortcut({ present, disabled, add }: { present: boolean; disabled: boolean; add(): void }) {
  const { t: tr } = useLocale();
  const { fitView } = useReactFlow();
  const measured = useStore((state: ReactFlowState) => Boolean(state.nodeLookup.get(AUTOMATION_CARD_ID)?.measured.height));
  const asked = useRef(false);
  function reveal() {
    asked.current = false;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Below the shortcuts, which float over the Canvas's top: the card's own controls stay clear of them on a phone.
    void fitView({ nodes: [{ id: AUTOMATION_CARD_ID }], padding: { top: '64px', right: '16px', bottom: '16px', left: '16px' }, minZoom: 0.35, maxZoom: 1, duration: reduced ? 0 : 200 });
  }
  // A card added by this press is shown once React Flow has measured it, after the Canvas's own fit for a new card.
  useEffect(() => {
    if (!asked.current || !present || !measured) return;
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [present, measured]);
  const label = tr(present ? 'Show the automation card' : 'Add automation');
  return <div className={styles.access}>
    <button type="button" className={`${styles.icon} ${styles.clock}`} data-automation-shortcut="" aria-label={label} disabled={disabled}
      onClick={() => { if (present) { reveal(); return; } asked.current = true; add(); }}><Icon size={20}>{paths.automations}</Icon></button>
    <span className={styles.tip} aria-hidden="true">{label}</span>
  </div>;
}
