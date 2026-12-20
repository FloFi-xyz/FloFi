// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { useCloakEligibility } from './private-balance';
import { Icon, paths } from './icons';
import styles from './private-entry.module.css';

/**
 * BUILD-FLOFI-UX-POLISH-001 (P05): the privacy icon at the top right of the start of a conversation — the way to the Canvas's existing private
 * workflow (Cloak), shown exactly when that workflow is offered (the same eligibility: a signed-in FloFi account whose Solana wallet signs
 * messages, on a deployment with Cloak). It opens the Canvas and that panel; it unlocks, signs, sends and executes nothing, and it makes no chat,
 * transaction or account activity private by itself. Loaded only where Cloak is compiled in (`start.tsx`).
 */
export default function PrivateEntry({ open }: { open(): void }) {
  const { t: tr } = useLocale();
  const { session } = useJupiter();
  const wallet = session?.account.address ?? null;
  const eligible = useCloakEligibility(wallet);
  if (!eligible || !wallet) return null;
  const label = tr('Private workflow');
  return <button type="button" className={`${styles.icon} ${styles.home}`} data-private-entry="" aria-label={label} title={label} onClick={open}>
    <Icon size={20}>{paths.ghost}</Icon>
  </button>;
}
