// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * V2-UX-TRANSFERS-002: the private message of one of the sender's transfer records, in its details. Read through the owner-checked action
 * (`sentTransferMessage`: only the wallet that sent it, verified in this browser or held by the signed-in account), which also records the
 * transfer's confirmed transaction from this run once it is reconciled. Nothing is shown when there is no message, it cannot be read here, or the
 * deployment keeps no messages.
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { sentTransferMessage } from '../app/transfer-message-action';

export function SentTransferMessage({ runId, owner }: { runId: string; owner: string }) {
  const { t } = useLocale();
  const [kept, setKept] = useState<{ readonly runId: string; readonly text: string; readonly confirmed: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    sentTransferMessage({ runId, sender: owner }).then(result => { if (live) setKept(result.ok && result.value ? { runId, ...result.value } : null); }, () => undefined);
    return () => { live = false; };
  }, [runId, owner]);
  if (!kept || kept.runId !== runId) return null;
  return <section className="execution-receipt-message" aria-label={t('Private message')} data-private-message="">
    <h3>{t('Private message')}</h3>
    <p><q>{kept.text}</q></p>
    <p className="muted">{t(kept.confirmed ? 'The recipient can read it in FloFi. It is not written on the blockchain.'
      : 'The recipient can read it in FloFi once this transfer is confirmed. It is not written on the blockchain.')}</p>
  </section>;
}
