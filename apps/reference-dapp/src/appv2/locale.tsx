// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { ReactNode } from 'react';
import { LocaleExtension, TextReplacements } from '../i18n/locale';
import { portuguese } from '../i18n/pt';
import { portugueseAppV2 } from '../i18n/pt-appv2';
import { portuguesePortfolioPage } from '../i18n/pt-portfolio-page';
import { catalogTranslator } from '../i18n/translate';
import { CONCISE_TEXT } from './concise-text';

/**
 * APPV2: the catalog the V2 surfaces translate with — V2's own labels (`i18n/pt-appv2.ts`) and the product's whole catalog, merged exactly as
 * V2 was approved (V2's keys first in order, so its templates are tried first; every existing translation of a shared word still wins). Only
 * V2 (`/app`) and the approved `/login` presentation use it: every other page translates with the product catalog alone, so no V2 label or
 * template changes a legacy page.
 */
export const appV2Catalog: Readonly<Record<string, string>> = Object.freeze({ ...portugueseAppV2, ...portuguesePortfolioPage, ...portuguese });
export const translateV2 = catalogTranslator(appV2Catalog);
export function AppV2Locale({ children }: { children: ReactNode }) {
  return <LocaleExtension translateWith={translateV2}><TextReplacements replace={CONCISE_TEXT}>{children}</TextReplacements></LocaleExtension>;
}
