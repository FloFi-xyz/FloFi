// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { ReactNode } from 'react';
import { useLocale } from '../i18n/locale';

/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P02): what the wallet will be asked for — each token access with its limit and spender, any other permission, and how
 * many confirmations to expect — read first in a valid Review, right under its title. At 1440 × 900 with three steps these rows used to end below the
 * card's fold while "Execute workflow" was already enabled. The same rows and values as before: only where they stand changes. `children`: the rows.
 */
export function ReviewWalletAsks({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  return <div className="review-wallet-asks" role="group" aria-label={t('What your wallet will ask')}><dl className="review-panel-rows review-decision-rows">{children}</dl></div>;
}
