// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: figures of a purchase as a person reads them, where the page's own catalog is not at hand (a chat, the worker). Pure. */
import { formatTokenAmount } from '../domain/wallet-portfolio.ts';
import type { RampRoute } from './providers.ts';

type Language = 'EN' | 'PT';
/** "R$ 1.000,00" in Portuguese and "R$1,000.00" in English, from a canonical decimal. */
export function fiatText(amount: string, fiat: string, language: Language): string {
  const [whole = '0', cents = ''] = amount.split('.'), grouped = whole.replace(/\B(?=(\d{3})+$)/g, language === 'PT' ? '.' : ','), figure = `${grouped}${language === 'PT' ? ',' : '.'}${cents.padEnd(2, '0').slice(0, 2)}`;
  return fiat === 'BRL' ? `R$${language === 'PT' ? '\u00a0' : ''}${figure}` : `${fiat} ${figure}`;
}
export const receivedText = (units: string, route: RampRoute, language: Language): string => language === 'PT' ? `${formatTokenAmount(units, route.decimals, language)} ${route.symbol} chegaram na ${route.networkName}.` : `${formatTokenAmount(units, route.decimals, language)} ${route.symbol} arrived on ${route.networkName}.`;
