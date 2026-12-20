// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';
import { Icon, paths } from './icons';
import styles from './private-entry.module.css';

/**
 * BUILD-FLOFI-UX-POLISH-001 (P05): the privacy icon at the top right of the start of a conversation — the way to the Canvas's existing private
 * workflow (Cloak). It opens the Canvas and that panel; it unlocks, signs, sends and executes nothing, and it makes no chat, transaction or
 * account activity private by itself. Loaded only where Cloak is compiled in (`start.tsx`).
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02): shown wherever Cloak is enabled, whatever wallet is selected. The panel it opens says what stands in
 * the way (sign-in, a Solana wallet, Mainnet, a compatible wallet, the unlock) and offers that one step; the private account itself is still
 * offered only to an eligible wallet.
 */
export default function PrivateEntry({ open }: { open(): void }) {
  const { t: tr } = useLocale();
  const label = tr('Private workflow');
  return <button type="button" className={`${styles.icon} ${styles.home}`} data-private-entry="" aria-label={label} title={label} onClick={open}>
    <Icon size={20}>{paths.ghost}</Icon>
  </button>;
}
