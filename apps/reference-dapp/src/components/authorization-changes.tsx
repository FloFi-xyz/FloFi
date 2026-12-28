// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/** BUILD-FLOFI-UFA-006 (P04): the one question asked when a step became worse than what its owner agreed to. In the approval page's own styles, and only then. */
import type { AuthorizationTerms, TermChange } from '../domain/authorization-terms';
import { useLocale } from '../i18n/locale';
import { TokenUnitsText } from './token-amount-text';

/** What is worse now than what was agreed, before a wallet is asked: what it was, and the new bound this press agrees to. */
export function AuthorizationChanges({ changes, limit = null, onAnswer }: { changes: readonly TermChange[]; /** The most the person gave, fees included: a higher fee can take the plan past it. */ limit?: AuthorizationTerms['limit']; onAnswer: (agreed: boolean) => void }) {
  const { t } = useLocale();
  return <div className="workflow-run-choice" role="group" aria-label={t('This changed since you authorized it')} data-authorization-changes="">
    <p><strong>{t('This changed since you authorized it')}</strong></p>
    <dl className="approval-facts">{changes.map(change => { const fee = change.kind === 'FEE', units = (value: string) => <TokenUnitsText units={value} decimals={change.decimals} symbol={change.symbol} rounding={fee ? 'up' : 'down'}/>;
      return <div key={`${change.step}:${change.kind}`} data-change={change.kind}><dt>{t(fee ? 'Step {0}, network fee at most' : 'Step {0}, you receive at least', String(change.step + 1))}</dt>
        <dd>{units(change.now)}</dd><dd>{t('was')} {change.agreed === null ? '—' : units(change.agreed)}</dd></div>; })}
      {limit && changes.some(change => change.kind === 'FEE') && <div data-change="LIMIT"><dt>{t('Your limit, fees included')}</dt><dd><TokenUnitsText units={limit.units} decimals={limit.decimals} symbol={limit.symbol}/> · {t('may be exceeded')}</dd></div>}</dl>
    <div className="approval-actions"><button type="button" onClick={() => onAnswer(true)}>{t('Accept and continue')}</button><button type="button" className="quiet" onClick={() => onAnswer(false)}>{t('Not now')}</button></div>
  </div>;
}
