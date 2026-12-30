// SPDX-License-Identifier: AGPL-3.0-only
/**
 * UX-01 · UX-02 · UX-03 · UX-05 (owner guidelines of 21-11-2026, pt-BR): the Simulate result's next action, the Execute Review's status, title and
 * decision rows (fee, token access, wallet confirmations) and the shortened recipient's disclosure. New keys only; shared words reuse the catalog.
 */
export const portugueseUxGuidelines: Readonly<Record<string, string>> = {
  // UX-05: the Simulate panel's next action (navigation to Execute only)
  'Continue to authorization': 'Continuar para autorização',
  // P11 (BUILD-FLOFI-PRODUCT-FIX-010): beside "which network?"
  'Your wallet holds no {0} on these networks. Buy or bring {0} first, or swap another token.': 'Você não tem {0} em nenhuma destas redes. Compre ou traga {0} antes, ou troque outro token.',
  // UX-03: the valid Review
  'Review ready · valid until {0}': 'Revisão pronta · válida até {0}', 'Check your operation': 'Confira sua operação', 'What your wallet will ask': 'O que sua carteira vai pedir',
  'At today\'s prices; your wallet sets the final fee.': 'Nos preços de agora; sua carteira define a taxa final.',
  'Paid by your wallet': 'Paga pela sua carteira', 'More information: {0}': 'Mais informações: {0}',
  'Access to {0}': 'Acesso ao {0}', '{0} can use it': '{0} pode usar', 'Other permissions': 'Outras permissões', 'Token access': 'Acesso a tokens',
  'Expected wallet confirmations': 'Confirmações previstas na carteira',
  // UX-01 / UX-03: a shortened recipient and its full address
  '{0}, show the full address {1}': '{0}, mostrar o endereço completo {1}', 'Full address': 'Endereço completo',
  'Paid by your wallet · at today\'s prices': 'Paga pela sua carteira · nos preços de agora', 'At today\'s prices': 'Nos preços de agora',
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the one presentation of a valid simulation, and its details
  '{0} · step {1} of {2}': '{0} · etapa {1} de {2}', 'Shortcuts': 'Atalhos',
  'You supply': 'Você deposita', 'You repay': 'Você paga', 'Amount details': 'Detalhes do valor', 'Fee details': 'Detalhes da taxa', 'What you will sign': 'O que você vai assinar',
  '{0} · taken out of the swap': '{0} · descontada da troca', 'Simulation expired. Refresh it to continue.': 'A simulação expirou. Atualize para continuar.',
  // UX-05: the chat's hand-off names the panel's next action
};
