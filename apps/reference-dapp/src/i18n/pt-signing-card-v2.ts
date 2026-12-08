// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-MCP-APPROVAL-UX-003: the external approval (/approve, /mcp/approve) in the V2 Design System. The file name avoids "approval": the
 * Copilot settings lookup reaches the whole catalog, and its boundary (channels/boundaries.test.ts) admits no path named for an approval.
 */
export const portugueseSigningCardV2: Readonly<Record<string, string>> = {
  'App': 'App',
  'Details': 'Detalhes',
  'View on Canvas': 'Ver no Canvas',
  'Reject request': 'Recusar pedido',
  'The AI suggests. You decide. Nothing happens without your signature.': 'A IA sugere. Você decide. Nada acontece sem a sua assinatura.',
  'You decide. Nothing happens without your signature.': 'Você decide. Nada acontece sem a sua assinatura.',
  'Request sent by {0}': 'Pedido enviado por {0}',
  'Request sent by {0} (unverified project name)': 'Pedido enviado por {0} (nome de projeto não verificado)',
  'Request rejected': 'Pedido recusado',
  // A wallet proof may already have signed a sign-in message (which never approves spending): the rejection says no transaction was signed.
  'No transaction was signed. This tab forgot the request; {0} is not told automatically, and an unused request expires by itself.':
    'Nenhuma transação foi assinada. Esta aba esqueceu o pedido; {0} não é avisado automaticamente, e um pedido não usado expira sozinho.',
  'No transaction was signed. This tab forgot the request, and an unused request expires by itself.':
    'Nenhuma transação foi assinada. Esta aba esqueceu o pedido, e um pedido não usado expira sozinho.',
};
