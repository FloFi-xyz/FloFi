// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (owner requirement: FloFi Wallet + Circle): FloFi's own consent card on `/approve`, shown before FloFi
 * Wallet is asked anything for a group whose network fee would be paid in USDC through Circle. On the address's first use it is the owner's
 * explicit confirmation of the EIP-7702 upgrade (Privy shows no confirmation screen for an EIP-7702 authorization, and FloFi Wallet's signing gate
 * refuses it until this consent was recorded); once the address is upgraded it asks about the USDC fee alone. MASTER-002 (P02): where the first use is paid
 * in ETH instead, it says so, and that the unused part of the maximum stays as this address's deposit. MASTER-003 (P02): where the address upgrades itself in the
 * transaction of its own first batch there is no deposit, and it says that the upgrade stays even if the payments fail.
 *
 * It sits inside the approval notice in the workflow panel's own visual language (`workflow-run-choice`, `approval-actions`), never a banner. A
 * labelled, described dialog (non-modal: the page stays readable) that takes focus when it opens and gives it back when it closes. It records,
 * signs and sends nothing itself: `onAnswer` does, after the owner's click.
 */
import { useEffect, useId, useRef } from 'react';
import { CIRCLE_CONSENT_DECLINE, CIRCLE_FEE_CONSENT, CIRCLE_PAYMENT_CONSENT, CIRCLE_UPGRADE_CONSENT, feeAmountText, FIRST_BATCH_CONSENT, FIRST_USE_CONSENT } from '../domain/token-fee';
import { useLocale } from '../i18n/locale';
import type { CircleConsentOffer } from './flofi-wallet-circle-flow';

export function CircleConsentCard({ offer, network, onAnswer }: { offer: CircleConsentOffer; network: string; onAnswer: (agreed: boolean) => void }) {
  const { t: tr } = useLocale();
  const id = useId(), card = useRef<HTMLDivElement>(null);
  // Focus moves into the card as it opens (its title and description are read first), and back to where it was once the owner answered.
  useEffect(() => {
    const previous = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    card.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const fee = offer.eth ? feeAmountText(offer.maxFee, 'wei', null, 'up') : feeAmountText(offer.maxFee, 'token', { symbol: 'USDC', decimals: 6 }, 'up');
  const own = offer.upgrade ? CIRCLE_UPGRADE_CONSENT : CIRCLE_FEE_CONSENT;
  // P05: a Batch Payment says why it runs this way (all payments or none), never that the owner's ETH is short.
  const words = offer.transaction ? { TITLE: CIRCLE_PAYMENT_CONSENT.UPGRADE_TITLE, WHAT: FIRST_BATCH_CONSENT.WHAT, SIGNATURES: FIRST_BATCH_CONSENT.SIGNATURES, AGREE: CIRCLE_UPGRADE_CONSENT.AGREE } : offer.eth ? { TITLE: CIRCLE_PAYMENT_CONSENT.UPGRADE_TITLE, WHAT: FIRST_USE_CONSENT.WHAT, SIGNATURES: FIRST_USE_CONSENT.SIGNATURES, AGREE: CIRCLE_UPGRADE_CONSENT.AGREE } : !offer.payment ? own : offer.upgrade ? { ...own, TITLE: CIRCLE_PAYMENT_CONSENT.UPGRADE_TITLE, WHAT: CIRCLE_PAYMENT_CONSENT.UPGRADE_WHAT } : { ...own, WHAT: CIRCLE_PAYMENT_CONSENT.WHAT };
  const described = offer.eth ? `${id}-what ${id}-unchanged ${id}-stays ${id}-signatures ${id}-fee ${id}-deposit` : offer.upgrade ? `${id}-what ${id}-unchanged ${id}-stays ${id}-signatures` : `${id}-what ${id}-signatures`;
  return <div ref={card} className="workflow-run-choice circle-consent" role="dialog" aria-labelledby={`${id}-title`} aria-describedby={described} tabIndex={-1}
    data-circle-consent={offer.upgrade ? 'upgrade' : 'fee'}>
    <p id={`${id}-title`}><strong>{tr(words.TITLE)}</strong></p>
    <p id={`${id}-what`}>{tr(words.WHAT, tr(network))}</p>
    {offer.upgrade && <p id={`${id}-unchanged`}>{tr(CIRCLE_UPGRADE_CONSENT.UNCHANGED)}</p>}
    {offer.upgrade && <p id={`${id}-stays`}>{tr(CIRCLE_UPGRADE_CONSENT.STAYS)}</p>}
    <p id={`${id}-signatures`}>{tr(words.SIGNATURES)}</p>
    {offer.eth ? <>
      <p id={`${id}-fee`}>{offer.about ? tr(FIRST_BATCH_CONSENT.FEE_TODAY, feeAmountText(offer.about, 'wei', null, 'up'), fee) : tr(FIRST_USE_CONSENT.FEE, fee)}</p>
      <p id={`${id}-deposit`}>{tr(offer.transaction ? FIRST_BATCH_CONSENT.LASTING : FIRST_USE_CONSENT.DEPOSIT)}{offer.chainId === 4663 && <> {tr(FIRST_USE_CONSENT.ROBINHOOD)}</>}</p>
    </> : <p className="muted">{tr('Network fee, at most {0} — paid from your USDC through Circle', fee)}</p>}
    <div className="approval-actions">
      <button type="button" onClick={() => onAnswer(true)}>{tr(words.AGREE)}</button>
      <button type="button" className="secondary" aria-describedby={`${id}-not-now`} onClick={() => onAnswer(false)}>{tr(CIRCLE_CONSENT_DECLINE.ACTION)}</button>
    </div>
    <p className="muted" id={`${id}-not-now`}>{tr(offer.payment ? CIRCLE_PAYMENT_CONSENT.NOTE : CIRCLE_CONSENT_DECLINE.NOTE)}</p>
  </div>;
}
