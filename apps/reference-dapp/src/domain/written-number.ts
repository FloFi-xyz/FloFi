// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The readers of one written number shared by FloFi's deterministic readers (the Copilot's authoring and the Jupiter Perps chat): every exact
 * reading of the digits as written, so a number with one reading is read and one with several ("1,000": one, or one thousand) is asked, never guessed.
 */
export const canonicalDecimal = (value: string): string => {
  const [whole, fraction = ''] = value.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return whole!.replace(/^0+(?=\d)/, '') + (trimmed ? '.' + trimmed : '');
};
/**
 * Every exact reading of one written number: 1.5 / 1,5 as decimals, 1,000 / 1.000 as grouped thousands, 1,000.50 and 1.000,50.
 * BUILD-FLOFI-INTELLIGENCE-001: a thousands group never starts a number with 0 — "0.001" and "0,005" are decimals only, never 1 or 5.
 */
export function amountReadings(token: string): string[] {
  const out: string[] = [];
  if (/^\d+(?:\.\d+)?$/.test(token)) out.push(token);
  if (/^\d+,\d+$/.test(token)) out.push(token.replace(',', '.'));
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(token) || /^[1-9]\d{0,2}(?:,\d{3})+$/.test(token)) out.push(token.replace(/[.,]/g, ''));
  if (/^[1-9]\d{0,2}(?:,\d{3})+\.\d+$/.test(token)) out.push(token.replace(/,/g, ''));
  if (/^[1-9]\d{0,2}(?:\.\d{3})+,\d+$/.test(token)) out.push(token.replace(/\./g, '').replace(',', '.'));
  return [...new Set(out.map(canonicalDecimal))];
}
