// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-CHAT-E2E-FIX-002: sequences of independent steps, the in-chat Review and its costs, unapplied Canvas edits and honest run status. */
export const portugueseChatE2eFix: Readonly<Record<string, string>> = {
  'Workflow actions': 'Ações do fluxo', 'Completed and reconciled': 'Concluída e reconciliada', 'Completed · {0} received': 'Concluída · {0} recebido',
  'Simulated now': 'Simulada agora',
  'Simulated with a fresh quote after step {0} reconciles; you confirm it separately': 'Simulada com uma cotação nova depois que a etapa {0} for reconciliada; você a confirma separadamente',
  'Uses {1} from step {0}': 'Usa {1} da etapa {0}',
  'Uses up to {1} from step {0}': 'Usa até {1} da etapa {0}',
  'Costs': 'Custos', 'Estimated total cost': 'Custo total estimado', 'Not available from this simulation': 'Não disponível nesta simulação', 'Excludes: {0}': 'Não inclui: {0}',
  'Cost lines in another unit': 'Linhas de custo em outra unidade', 'Step {0} (simulated after the steps before it)': 'Etapa {0} (simulada depois das etapas anteriores)',
  'Steps {0} (simulated after the steps before them)': 'Etapas {0} (simuladas depois das etapas anteriores)',
  '{0} separate wallet transactions. If a step fails or you stop, the steps already done are not undone.':
    '{0} transações separadas na carteira. Se uma etapa falhar ou você parar, as etapas já feitas não são desfeitas.',
  'Approvals and limits': 'Aprovações e limites', 'Wallet and quote': 'Carteira e cotação', 'Step {0} of {1}: {2}': 'Etapa {0} de {1}: {2}', '{0} of {1} workflow steps completed': '{0} de {1} etapas do fluxo concluídas',
  'Step {0} ({1} on {2}) cannot run as part of a multi-action workflow yet: FloFi executes this action only as its own workflow. Nothing was simulated or sent.':
    'A etapa {0} ({1} em {2}) ainda não pode ser executada dentro de um fluxo com várias ações: a FloFi executa esta ação apenas como um fluxo próprio. Nada foi simulado nem enviado.',
  'Step {0} cannot spend what step {1} delivered: FloFi has not independently proven that delivery yet. Nothing was simulated or sent.':
    'A etapa {0} não pode gastar o que a etapa {1} entregou: a FloFi ainda não comprovou essa entrega de forma independente. Nada foi simulado nem enviado.',
  'Step {0} has nothing to spend: step {1} delivered none of its asset.': 'A etapa {0} não tem nada para gastar: a etapa {1} não entregou nenhuma quantidade do ativo.',
  'Step {0} cannot spend the amount step {1} delivered: the step refuses that amount.': 'A etapa {0} não pode gastar o valor que a etapa {1} entregou: a etapa recusa esse valor.',
  'Step {0} ({1} on {2}) cannot run on this deployment: its provider is not available here. Nothing was simulated or sent.':
    'A etapa {0} ({1} em {2}) não pode ser executada nesta implantação: o provedor não está disponível aqui. Nada foi simulado nem enviado.',
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-09): the dependent-bridge limitation, stated before the funding step is authorized.
  'A later bridge step is quoted by its provider only after this step delivers, so its route for the exact delivered amount cannot be guaranteed yet; providers can refuse very small amounts. A completed step is never repeated.':
    'Uma etapa de ponte posterior só é cotada pelo provedor depois que esta etapa entregar, então a rota para o valor exato entregue ainda não pode ser garantida; provedores podem recusar valores muito pequenos. Uma etapa concluída nunca é repetida.',
  'Confirm each step · Step {0} of {1}: {2}. Each step is simulated, reviewed and confirmed in your wallet on its own, in order; this result covers this step only.':
    'Confirmar cada etapa · Etapa {0} de {1}: {2}. Cada etapa é simulada, revisada e confirmada na sua carteira separadamente, em ordem; este resultado cobre apenas esta etapa.',
  'All {0} steps completed.': 'As {0} etapas foram concluídas.',
  'This edit is no longer pending.': 'Esta edição já não está pendente.',
  'This change cannot be applied to the current workflow.': 'Esta alteração não pode ser aplicada ao fluxo atual.',
  'Not requested': 'Não solicitado',
  'Simulated or reviewed only: no wallet request was made, so nothing was sent.': 'Apenas simulado ou revisado: nenhum pedido foi feito à carteira, então nada foi enviado.',
  'The simulation or Review recorded an issue before any wallet request, so nothing was sent.': 'A simulação ou a revisão registrou um problema antes de qualquer pedido à carteira, então nada foi enviado.',
  'Simulation details': 'Detalhes da simulação', 'Execution details': 'Detalhes da execução', 'Result details': 'Detalhes do resultado',
};
