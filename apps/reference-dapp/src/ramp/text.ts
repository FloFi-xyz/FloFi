// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: figures of a purchase as a person reads them, where the page's own catalog is not at hand (a chat, the worker). Pure. */
import type { RampRoute } from './providers.ts';

type Language = 'EN' | 'PT';
/** "R$ 1.000,00" in Portuguese and "R$1,000.00" in English, from a canonical decimal. */
export function fiatText(amount: string, fiat: string, language: Language): string {
  const [whole = '0', cents = ''] = amount.split('.'), grouped = whole.replace(/\B(?=(\d{3})+$)/g, language === 'PT' ? '.' : ','), figure = `${grouped}${language === 'PT' ? ',' : '.'}${cents.padEnd(2, '0').slice(0, 2)}`;
  return fiat === 'BRL' ? `R$${language === 'PT' ? '\u00a0' : ''}${figure}` : `${fiat} ${figure}`;
}
/** That a purchase arrived, for a chat: where, and never how much. */
export const arrivedText = ({ symbol, networkName }: Pick<RampRoute, 'symbol' | 'networkName'>, language: Language): string => language === 'PT' ? `O ${symbol} que você comprou chegou na ${networkName}.` : `The ${symbol} you bought arrived on ${networkName}.`;
