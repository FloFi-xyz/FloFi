// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: what a Guardian tells its owner in a chat (`automations/copy.ts`). Its metrics and conditions carry their own words (`automations/guardian.ts`). */
export const portugueseGuardianNotify: Readonly<Record<string, string>> = Object.freeze({
  'Your condition is met.': 'A sua condição foi atingida.', 'Your condition is met: {0}': 'A sua condição foi atingida: {0}',
  'The alert is over. Your condition is no longer met.': 'O alerta terminou. A sua condição não está mais atingida.', 'The alert is over: {0}': 'O alerta terminou: {0}',
  'Your condition is no longer met: {0}': 'A sua condição não está mais atingida: {0}',
  '+{0} in FloFi': '+{0} no FloFi', 'Open FloFi to see the details.': 'Abra o FloFi para ver os detalhes.',
  'You can prepare a workflow in FloFi.': 'Você pode preparar um fluxo no FloFi.', 'You can prepare a workflow to {0}.': 'Você pode preparar um fluxo para {0}.', 'Prepare in FloFi': 'Preparar no FloFi',
  // What a Guardian can prepare (`automations/copy.ts` RECIPE_WORDS)
  'repay part of the debt': 'pagar parte da dívida', 'add collateral': 'adicionar garantia', 'withdraw the deposit': 'sacar o depósito', 'collect the fees': 'coletar as taxas',
  'close the position': 'encerrar a posição', 'move the deposit to another market': 'mover o depósito para outro mercado', 'rebalance the position': 'rebalancear a posição',
  'convert the stablecoin': 'converter a stablecoin', 'supply the available balance': 'depositar o saldo disponível',
});
