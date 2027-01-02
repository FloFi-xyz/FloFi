// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): Portuguese for the integrated FloFi fee in Review, results and refusals (new keys only). */
export const portugueseIntegratedFee: Readonly<Record<string, string>> = Object.freeze({
  'Recipient receives': 'O destinatário recebe',
  'FloFi fee (0.80%)': 'Taxa FloFi (0,80%)',
  'Total from your wallet': 'Total debitado da sua carteira',
  'Operation amount': 'Valor da operação',
  'Collected': 'Cobrada',
  'Included in this transaction': 'Incluída nesta transação',
  // Why a feeable Review is not charged (`domain/platform-fee-review.ts` platformFeeNotChargedReason).
  'it is not one transaction': 'não é uma única transação',
  'bridges are not included': 'pontes não estão incluídas',
  'wrapping and unwrapping are not included': 'conversões de ETH para WETH e vice-versa não estão incluídas',
  'not available with this way of paying the network fee': 'indisponível com esta forma de pagar a taxa de rede',
  'the transaction has no room for it': 'a transação não tem espaço para ela',
  'not available on this network': 'indisponível nesta rede',
  'not available for this operation': 'indisponível para esta operação',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): FloFi Wallet's own batch, prepared without the FloFi fee its Review showed (`domain/approved-ux.ts`).
  'The FloFi fee is no longer what your review showed, so nothing was sent. Review it again.': 'A taxa da FloFi não é mais a que a sua revisão mostrou, então nada foi enviado. Revise novamente.',
});
