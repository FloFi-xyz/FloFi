// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (final UX review UX-l2, UX-m2): Portuguese for the Kamino Lend / Jupiter Lend strings the catalog test
 * cannot see (`as const` tables, Review row labels built in domain code, attempt-state words, the Dashboard's identifier and action labels), and a
 * guard that no template of the lending catalogs (spread first in `pt.ts`, so tried first) captures another catalog message.
 */
import { describe, expect, it } from 'vitest';
import { portuguese } from './pt';
import { translate } from './translate';
import { portugueseUxRefinementParameterized } from './pt-ux-refinement';
import { portugueseSolanaLendingExec } from './pt-solana-lending-exec';
import { portugueseSolanaLendingCards } from './pt-solana-lending-cards';
import { portugueseSolanaLendingChat } from './pt-solana-lending-chat';
import { portugueseSolanaLendingSurfaces } from './pt-solana-lending-surfaces';
import { portugueseSolanaLendingDashboard } from './pt-solana-lending-dashboard';
import { SOLANA_LENDING_ATTEMPT_STATES, SOLANA_LENDING_EVIDENCE, SOLANA_LENDING_OPERATION_LABELS, SOLANA_LENDING_POSITION_KINDS, SOLANA_LENDING_SETUP_LABELS,
  SOLANA_LENDING_VERDICTS } from '../domain/solana-lending-review';
import { lendingActionLabel, lendingIdentifierLabel, lendingReadOnly } from '../components/dashboard/defi-positions';

/** Labels the Review, the result and the cards compose in code (row labels, buttons, headings): each must read in Portuguese. */
const LABELS = [
  // Review rows (`solanaLendingReviewView`) and the position / limits tables.
  'Operation', 'Protocol', 'Market', 'Amount', 'Repay all, at most', 'Withdraw all, expected', 'Spends at most', 'Receives at least', 'Position',
  'New position (created by this transaction)', 'Existing position', 'Estimated network fee', 'Network fee and account rent, at most', 'One-time account rent',
  'Deposits', 'Borrows', 'Collateral', 'Debt', 'Debt ratio', 'Earn shares', 'Underlying value', 'Max LTV', 'Liquidation LTV', 'Max LTV (collateral factor)',
  'Liquidation threshold', 'Liquidation max limit', 'Before', 'After', 'None',
  // The panel's controls, sections and result.
  'Solana lending', 'Simulate lending', 'Review lending', 'Lending review', 'Position before and after', 'Protocol limits', 'Accounts this transaction creates',
  'Network costs', 'Review validity', 'Accept Supply review', 'Accept Borrow review', 'Accept Repay review', 'Accept Withdraw review', 'Lending result',
  'Network fee paid', 'Transaction', 'Explorer', 'View transaction', 'Download Evidence Bundle', 'Download execution record', 'Observe existing transaction',
  'Wallet connected', 'Connect Solana wallet', 'Show technical details',
  // The card's amount labels and its facts.
  'You send', 'You send at most', 'You receive everything (expected)', 'Lending protocol', 'Lending market', 'Earn (not collateral)', 'Refresh values',
  'Protocol incentives are not included in these figures.', 'Outdated values', 'Supply APR', 'Borrow APR', 'Est. APY', 'Rewards APR', 'Utilization',
  'Remaining deposit cap', 'Available liquidity', 'Remaining borrow cap', 'No (Earn deposit)', 'Isolated vault', 'Base rate read on chain, variable.',
  'Base rate read on chain, variable. Protocol incentives are not included.', 'Derived from the APR: not a protocol figure, not a promise.',
  'Shown separately: not included in the rate above.', 'A Jupiter Lend Earn deposit cannot back a loan.',
] as const;

describe('Portuguese for the Solana lending strings the catalog scan cannot see', () => {
  it('every Review, panel and card label reads in Portuguese', () => {
    for (const label of LABELS) expect(translate('PT', label), label).not.toBe(label);
  });
  it('every code table of the Review and the run (operations, setup accounts, position kinds, verdicts, evidence) reads in Portuguese', () => {
    for (const table of [SOLANA_LENDING_OPERATION_LABELS, SOLANA_LENDING_SETUP_LABELS, SOLANA_LENDING_POSITION_KINDS, SOLANA_LENDING_VERDICTS, SOLANA_LENDING_EVIDENCE])
      for (const value of Object.values(table)) expect(translate('PT', value), value).not.toBe(value);
  });
  it('every attempt state is a sentence of its own, never a raw code or a shared one-word key ("confirmed" is not the plural "confirmadas")', () => {
    for (const [state, key] of Object.entries(SOLANA_LENDING_ATTEMPT_STATES)) {
      expect(Object.hasOwn(portuguese, key), state).toBe(true);
      const shown = translate('PT', key, translate('PT', 'Supply'));
      expect(shown, state).not.toBe(translate('EN', key, 'Supply'));
      expect(shown, state).not.toMatch(/[A-Z]{3,}_|\b(?:prepared|submitting|pending|confirmed|cancelled|reverted|expired|not found|not submitted)\b/);
    }
    expect(translate('PT', SOLANA_LENDING_ATTEMPT_STATES.CONFIRMED!, 'Depositar')).toBe('Depositar: transação confirmada');
  });
  it('the Dashboard\'s identifier, read-only and action labels read in Portuguese; Repay all / Withdraw all are one pair everywhere', () => {
    for (const table of [lendingIdentifierLabel, lendingReadOnly, lendingActionLabel]) for (const value of Object.values(table)) expect(translate('PT', value), value).not.toBe(value);
    expect([translate('PT', 'Repay all'), translate('PT', 'Withdraw all')]).toEqual(['Pagar tudo', 'Retirar tudo']);
    for (const [label, pt] of [['Repay all, at most', 'Pagar tudo'], ['Withdraw all, expected', 'Retirar tudo']] as const) expect(translate('PT', label), label).toContain(pt);
  });
});

describe('the lending catalogs never capture another message as a template (UX-m2)', () => {
  // Same template list, in the same order, as `translate`.
  const parameterOnly = new Set(Object.keys(portugueseUxRefinementParameterized));
  const templates = Object.keys(portuguese).filter(key => key.includes('{0}') && !parameterOnly.has(key)).map(key => ({ key,
    pattern: new RegExp('^' + key.split(/(\{\d+\})/).map(part => /^\{\d+\}$/.test(part) ? '(.+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$') }));
  const lending = new Set([portugueseSolanaLendingExec, portugueseSolanaLendingCards, portugueseSolanaLendingChat, portugueseSolanaLendingSurfaces,
    portugueseSolanaLendingDashboard].flatMap(catalog => Object.keys(catalog)));
  /**
   * Known captures the chat area still has to resolve (its catalog is edited by that area): `Exactly {0}` (Copilot planning) captures the existing
   * `Exactly {0} to {1} (never unlimited)`, and three short chat templates come before their longer forms. Listed so this guard stays strict for
   * every other key; remove each once the chat catalog changes.
   */
  const PENDING_CHAT_FIX: ReadonlySet<string> = new Set([]);
  const captures = () => {
    const found: { readonly template: string; readonly key: string }[] = [];
    for (const { key } of templates) for (const fill of [(i: number) => `ZQ${i}X`, (i: number) => `${i + 1}.5 USDC`]) {
      const text = key.replace(/\{(\d+)\}/g, (_, i: string) => fill(Number(i)));
      if (Object.hasOwn(portuguese, text)) continue;
      const first = templates.find(template => template.pattern.test(text));
      if (first && first.key !== key && lending.has(first.key) && !PENDING_CHAT_FIX.has(first.key)) found.push({ template: first.key, key });
    }
    return [...new Set(found.map(item => `${item.template} captures ${item.key}`))];
  };
  it('every other template message, filled with sentinel values, is matched first by its own key — never by a Kamino Lend / Jupiter Lend template', () => {
    expect(captures()).toEqual([]);
  });
  it('value-only joins are preserved values, not catalog templates', () => {
    expect(Object.hasOwn(portuguese, '{0} (slot {1})')).toBe(false);
    expect(translate('PT', '{0} (slot {1})', '2026-11-29 04:00 UTC', '7')).toBe('2026-11-29 04:00 UTC (slot 7)');
  });
});
