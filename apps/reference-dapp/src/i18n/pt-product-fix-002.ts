// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-FIX-002: Portfolio liquidity card (P03), position actions (P04), protocol links (P05). New keys only. */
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
};
