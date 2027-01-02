// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-FIX-002: Portfolio liquidity card (P03), position actions (P04), protocol links (P05), execution explanations (P06). New keys only. */
export const portugueseProductFix002: Readonly<Record<string, string>> = {
  'View on {0}': 'Ver em {0}',
  'Estimated value': 'Valor estimado',
  '≈ {0} (partial: {1} not priced)': '≈ {0} (parcial: {1} sem preço)',
  '≈ {0} (partial)': '≈ {0} (parcial)',
  'Full range (0 to ∞)': 'Faixa completa (0 a ∞)',
  'Fees and tokens the protocol has already checkpointed for this position. They are part of what a collection pays.':
    'Taxas e tokens que o protocolo já registrou para esta posição. Fazem parte do que uma coleta paga.',
  'Exactly what collecting would pay now: the recorded amounts plus the fees earned since. Your liquidity is not included.':
    'Exatamente o que uma coleta pagaria agora: os valores registrados mais as taxas ganhas desde então. Sua liquidez não está incluída.',
  'Nothing to collect right now.': 'Nada para coletar agora.',
  'Position actions are not available on this page right now. Open the position in chat or in the Editor; nothing was sent.':
    'As ações da posição não estão disponíveis nesta página agora. Abra a posição no chat ou no Editor; nada foi enviado.',
  'This action is not available for this position as it was last read. Refresh the positions and try again; nothing was sent.':
    'Esta ação não está disponível para a posição como foi lida por último. Atualize as posições e tente de novo; nada foi enviado.',
  'This position’s pool no longer matches FloFi’s verified pool. Refresh the positions; nothing was sent.':
    'O pool desta posição não corresponde mais ao pool verificado pela FloFi. Atualize as posições; nada foi enviado.',
  'FloFi cannot prepare actions for Uniswap positions on this network yet. You can manage it on Uniswap; nothing was sent.':
    'A FloFi ainda não prepara ações para posições da Uniswap nesta rede. Você pode gerenciá-la na Uniswap; nada foi enviado.',
  // P06: what happened, whether funds moved and what to do now.
  'This request was not sent, so it moved no funds. Review it again and sign when you are ready.':
    'Este pedido não foi enviado e não movimentou fundos. Revise de novo e assine quando estiver pronto.',
  'Continue in the chat': 'Continuar no chat',
  'An earlier step already ran. Continue in the browser where you started, so it is not repeated.': 'Uma etapa anterior já foi executada. Continue no navegador onde você começou, para não repeti-la.',
  'You declined the request in your wallet, so it was not sent and moved no funds. Nothing is retried automatically. Review it again and sign when you are ready.':
    'Você recusou o pedido na carteira. Ele não foi enviado e não movimentou fundos. Nada é repetido automaticamente. Revise de novo e assine quando estiver pronto.',
  'The request expired before the network included it and can no longer execute. It moved no funds and cost no network fee. Refresh the quote and sign again if you still want it.':
    'O pedido expirou antes de a rede incluí-lo e não pode mais ser executado. Ele não movimentou fundos nem custou taxa de rede. Atualize a cotação e assine de novo se ainda quiser.',
  'The transaction reached the network but was reverted, so the amount did not move. The network fee for the attempt was still charged. Review the workflow before you try again.':
    'A transação chegou à rede, mas foi revertida, então o valor não foi movimentado. A taxa de rede da tentativa foi cobrada mesmo assim. Revise o fluxo antes de tentar de novo.',
  'FloFi cannot yet confirm whether the transaction executed, so the outcome is still unverified. Do not sign it again: FloFi keeps checking the network. Check the transaction status for the latest.':
    'A FloFi ainda não consegue confirmar se a transação foi executada, então o resultado ainda não foi verificado. Não assine de novo: a FloFi continua verificando a rede. Consulte o status da transação para a informação mais recente.',
  'Some steps are confirmed and their funds moved as recorded; the next step did not complete. Review the remaining steps before you continue. Confirmed steps are never repeated.':
    'Algumas etapas estão confirmadas e seus fundos foram movimentados como registrado; a etapa seguinte não foi concluída. Revise as etapas restantes antes de continuar. Etapas confirmadas nunca se repetem.',
  'A step did not complete. Any confirmed steps stay recorded and nothing is retried automatically. Check the step for details before you continue.':
    'Uma etapa não foi concluída. Etapas confirmadas continuam registradas e nada é repetido automaticamente. Confira a etapa para ver os detalhes antes de continuar.',
};
