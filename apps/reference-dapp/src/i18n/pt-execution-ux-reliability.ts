// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001: a bridge whose delivery is verified on the destination network while FloFi still verifies its finality
 * (EXEC-02), the Assistant's answers to "did it work?" about the current execution (CHAT-01), the Dashboard's run details while their optional
 * verification loads (PERF-01) and the Admin's account of why a recovery stopped again (ADMIN-01). Only new keys.
 */
export const portugueseExecutionUxReliability: Readonly<Record<string, string>> = {
  // EXEC-02: destination observed, definitive reconciliation pending.
  'Transfer observed on {0}': 'Transferência observada em {0}',
  'Transfer observed on destination chain': 'Transferência observada no destino',
  'Delivered · awaiting final confirmation': 'Entregue · aguardando confirmação final',
  'FloFi is checking the final result. The status updates on its own; nothing to sign.': 'A FloFi está verificando o resultado final. O status se atualiza sozinho; nada a assinar.',
  // PERF-01: the listed summary is shown while the full record loads.
  'Loading execution details…': 'Carregando os detalhes da execução…',
};
