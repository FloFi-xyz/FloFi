// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians where they are managed (`appv2/guardians.tsx`), their form (`appv2/guardian-form.tsx`), a prepared workflow before it is opened
 * (`appv2/guardian-prepare.tsx`) and the Automations page's row of one. In the product's catalog, because the Automations page is drawn by both presentations. New keys only.
 */
export const portugueseGuardianPage: Readonly<Record<string, string>> = Object.freeze({
  // The section and its rows
  'Guardians': 'Guardians', 'New Guardian': 'Novo Guardian', 'No Guardian yet.': 'Nenhum Guardian ainda.', 'Connect a wallet to create a Guardian.': 'Conecte uma carteira para criar um Guardian.', 'Loading your Guardians…': 'Carregando seus Guardians…',
  'In {0} wallets': 'Em {0} carteiras', 'Delete this Guardian?': 'Excluir este Guardian?', 'What it watches': 'O que ele acompanha', 'Not followed': 'Fora do acompanhamento', 'Loading the history…': 'Carregando o histórico…',
  'Its wallets have different settings. Edit it to make them the same.': 'As carteiras dele têm configurações diferentes. Edite para deixá-las iguais.', 'Monitor position': 'Monitorar posição', 'Manage Guardian': 'Gerenciar Guardian',
  'Alert from {0}': 'Alerta de {0}', 'Alert dismissed.': 'Alerta descartado.',
  // The form
  'Edit Guardian': 'Editar Guardian', 'Create Guardian': 'Criar Guardian', 'What to watch': 'O que acompanhar', 'Whole wallet': 'Carteira inteira', 'All positions': 'Todas as posições', 'all': 'todas', 'Start over': 'Começar de novo',
  'Rises by more than': 'Sobe mais de', 'Rises by at least': 'Sobe pelo menos', 'Falls by more than': 'Cai mais de', 'Falls by at least': 'Cai pelo menos', 'points': 'pontos', 'Markets': 'Mercados', 'Same network': 'Mesma rede', 'Any network': 'Qualquer rede',
  'Minimum TVL (USD)': 'TVL mínimo (USD)', 'All of these': 'Todas estas', 'Any of these': 'Qualquer uma destas', 'For how long': 'Por quanto tempo', 'At once': 'Na hora', 'Nothing found now': 'Nada encontrado agora',
  'What it does': 'O que ele faz', 'Only record': 'Só registrar', 'Prepare a workflow': 'Preparar um fluxo', 'Choose': 'Escolher', 'Repay the loan': 'Pagar o empréstimo', 'Add collateral': 'Adicionar garantia',
  'Withdraw the deposit': 'Sacar o depósito', 'Rebalance the position': 'Rebalancear a posição', 'Remove the liquidity': 'Retirar a liquidez', 'Collect the fees': 'Coletar as taxas', 'Convert the coin': 'Converter a moeda', 'Move the deposit': 'Mover o depósito',
  'Supply the balance': 'Depositar o saldo', 'Until': 'Até', 'New range': 'Nova faixa', 'Same width as now': 'Mesma largura de agora', 'Percent on each side': 'Percentual de cada lado', 'Into': 'Para', 'Keep in the wallet': 'Manter na carteira',
  'Changes': 'Mudanças', 'yes': 'sim', 'no': 'não',
  'Notify again after': 'Avisar de novo após', 'Tell me when it is over': 'Avisar quando passar', 'Also on Telegram': 'Também no Telegram',
  // A prepared workflow
  'Prepare workflow': 'Preparar fluxo', 'Prepare step 2': 'Preparar etapa 2', 'Prepared workflow': 'Fluxo preparado', 'Choose one': 'Escolha uma opção', 'Estimate': 'Estimativa', 'Open in Build': 'Abrir no Build',
  'Connect wallet {0} to open it.': 'Conecte a carteira {0} para abrir.', 'A workflow is being executed. Open this one when it ends.': 'Um fluxo está em execução. Abra este quando ele terminar.',
});
