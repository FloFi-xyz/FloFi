// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin-origin bridge runs in the Dashboard runs view and receipt, and as a workflow's first step. */
export const portugueseBitcoinOriginRuns: Readonly<Record<string, string>> = {
  'Bitcoin bridge': 'Bridge de Bitcoin',
  'Relay refunded the Bitcoin deposit. FloFi verified the refund on the Bitcoin network; nothing was delivered.':
    'A Relay reembolsou o depósito em Bitcoin. A FloFi verificou o reembolso na rede Bitcoin; nada foi entregue.',
  'The Bitcoin deposit did not execute, so nothing was delivered. Nothing is retried automatically.':
    'O depósito em Bitcoin não foi executado, então nada foi entregue. Nada é repetido automaticamente.',
  'Refund observed · awaiting verification': 'Reembolso observado · aguardando verificação',
  '{0} (final)': '{0} (finalizado)',
  '{0} (not final yet)': '{0} (ainda não finalizado)',
  'Relay order': 'Ordem na Relay',
  'Verified on chain · final · bound to the Relay order': 'Verificada na rede · final · vinculada à ordem da Relay',
  'Verified on chain · awaiting finality': 'Verificada na rede · aguardando finalidade',
  'Observed · not bound to the Relay order yet': 'Observada · ainda não vinculada à ordem da Relay',
  'Refund evidence': 'Evidência do reembolso',
  'Not bound to the Relay order': 'Não vinculado à ordem da Relay',
  'Verified on Bitcoin · {0} confirmations · bound to the Relay order': 'Verificado no Bitcoin · {0} confirmações · vinculado à ordem da Relay',
  'Bound to the Relay order · {0} confirmations so far': 'Vinculado à ordem da Relay · {0} confirmações até agora',
  'Recorded · its hash matches the bundle': 'Registrada · o hash corresponde ao pacote',
  'Recorded · its hash could not be verified': 'Registrada · não foi possível verificar o hash',
  'Recorded as owed · {0} · not collected': 'Registrada como devida · {0} · não cobrada',
  'Waived: the bridge did not complete': 'Dispensada: o bridge não foi concluído',
};
