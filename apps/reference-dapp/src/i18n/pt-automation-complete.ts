// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: calendars (monthly, every two weeks, chosen days and times), an ended automation used again, and the actions and conditions
 * automations gained. New keys only.
 */
export const portugueseAutomationComplete: Readonly<Record<string, string>> = Object.freeze({
  // Calendars
  'Every two weeks': 'A cada duas semanas', 'Every month': 'Todo mês', 'Chosen days and times': 'Dias e horários à escolha', 'First date': 'Primeira data', 'Day of the month': 'Dia do mês',
  'Of the week': 'Da semana', 'Of the month': 'Do mês', 'Weekdays': 'Dias da semana', 'Days of the month': 'Dias do mês',
  'Other times of the day': 'Outros horários do dia', 'Extra time {0}': 'Horário extra {0}', 'Add a time': 'Adicionar horário', 'Next: {0}': 'Próxima: {0}',
  // An operation or a workflow, repeated
  'Recurring operation': 'Operação recorrente',
  'FloFi cannot read this operation.': 'O FloFi não consegue ler esta operação.', 'This workflow is too long to repeat. Split it into two automations.': 'Este fluxo é longo demais para repetir. Divida em duas automações.',
  'This operation cannot be repeated by an automation.': 'Esta operação não pode ser repetida por uma automação.',
  'A native Bitcoin payment cannot be repeated: it is signed in your Bitcoin wallet, which has no automations.': 'Um pagamento em Bitcoin nativo não pode ser repetido: ele é assinado na sua carteira Bitcoin, que não tem automações.',
  'Native BTC cannot start a repeated workflow. A recurring BTC sale by itself can.': 'BTC nativo não pode iniciar um fluxo repetido. Uma venda recorrente de BTC, sozinha, pode.',
  'Say where it goes: a repeated transfer needs a written recipient.': 'Diga para onde vai: um envio repetido precisa de um destinatário escrito.',
  'This plan moves more than one asset, so an amount limit cannot count it. Limit how many times it runs instead.': 'Este plano move mais de um ativo, então um limite de valor não consegue contá-lo. Limite quantas vezes ele roda.',
  'This deposit or loan is for another wallet. An automation can only use the wallet that creates it.': 'Este depósito ou empréstimo é para outra carteira. Uma automação só usa a carteira que a cria.',
  'FloFi cannot repeat this operation on this deployment.': 'O FloFi não pode repetir esta operação nesta instalação.',
  'This batch payment cannot be sent as one transaction on this network, so FloFi cannot repeat it.': 'Este pagamento em lote não pode ser enviado como uma só transação nesta rede, então o FloFi não pode repeti-lo.',
  'An automation repeats at most 8 operations. Split this workflow into two.': 'Uma automação repete no máximo 8 operações. Divida este fluxo em dois.', 'Connect the operations in one sequence first.': 'Primeiro ligue as operações em uma única sequência.',
  'There is no operation here to repeat yet.': 'Ainda não há operação aqui para repetir.',
  'FloFi cannot review this operation. Check its values.': 'O FloFi não consegue revisar esta operação. Confira os valores.',
  'Executed and verified': 'Executada e verificada', 'Ended before its last step': 'Terminou antes da última etapa',
  'Ended by you before anything was sent': 'Encerrada por você antes de qualquer envio', 'Not started in time': 'Não começou a tempo',
  'Edit the condition': 'Editar a condição', 'A saved workflow': 'Um fluxo salvo', 'The workflow you chose': 'O fluxo que você escolheu', 'Checking the workflow…': 'Verificando o fluxo…', 'Open the Canvas': 'Abrir o Canvas',
  'Build the operation on the Canvas and save it. Then choose it here.': 'Monte a operação no Canvas e salve. Depois escolha aqui.',
  'The previous one was sent and has no final result yet. Wait for it, then review this one.': 'A anterior foi enviada e ainda não tem resultado final. Espere por ele e depois revise esta.',
  'You already started this one. Continue it where you left off.': 'Você já começou esta. Continue de onde parou.',
  'This link was replaced or withdrawn. Open the proposal again in Automations.': 'Este link foi substituído ou retirado. Abra a proposta de novo em Automações.',
  'This link expired. Open the proposal again in Automations.': 'Este link expirou. Abra a proposta de novo em Automações.',
  // Price history and totals across networks
  'Price history': 'Histórico de preços', 'Price change over days': 'Variação do preço em dias', 'Volatility over days': 'Volatilidade em dias', 'Volatility over days, recent days count more (EWMA)': 'Volatilidade em dias, com peso maior nos recentes (EWMA)',
  'Beta against another asset': 'Beta em relação a outro ativo', 'Balance across networks': 'Saldo somado nas redes', 'Value of a balance across networks': 'Valor de um saldo somado nas redes',
  'From the closes of each day at 00:00 UTC. It describes days that are over, not what comes next.': 'Pelos fechamentos de cada dia às 00:00 UTC. Descreve dias que já passaram, não o que vem depois.',
  '1 moves as the other one does, 2 twice as much, below 0 the opposite way. It describes days that are over.': '1 se move como o outro, 2 o dobro, abaixo de 0 no sentido oposto. Descreve dias que já passaram.',
  'The same issuer’s token on every network of this wallet, outside positions. Each balance counts once.': 'O mesmo token do emissor em todas as redes desta carteira, fora de posições. Cada saldo conta uma vez.',
  'Enter a number of days from 7 to 90.': 'Informe um número de dias de 7 a 90.', 'Enter a number of days from 14 to 90.': 'Informe um número de dias de 14 a 90.',
  'Check the number of days: 7 to 90, or 14 to 90 for a beta.': 'Confira o número de dias: 7 a 90, ou 14 a 90 para um beta.', 'This asset is on one network only. Compare its wallet balance instead.': 'Este ativo está em uma só rede. Compare o saldo dele na carteira.',
  'The price history has a gap': 'O histórico de preços tem uma lacuna', 'The last daily price is too old': 'O último preço diário está velho demais', 'There is no price history': 'Não há histórico de preços', 'The price history could not be read': 'O histórico de preços não pôde ser lido',
  'The price did not move, so this cannot be worked out': 'O preço não se moveu, então isto não pode ser calculado',
  'Private balances (Cloak) are not read by automations.': 'Saldos privados (Cloak) não são lidos pelas automações.',
  'FloFi could not check this operation now. Try again.': 'O FloFi não conseguiu verificar esta operação agora. Tente de novo.',
  'Leave at least 30 minutes between two times, so each proposal can be signed.': 'Deixe pelo menos 30 minutos entre dois horários, para dar tempo de assinar cada proposta.',
  'This payment was opened in another window or device. Finish it there. If you closed it, simulate again here.': 'Este pagamento foi aberto em outra janela ou aparelho. Conclua por lá. Se você fechou, simule de novo aqui.',
  'Choose at least one day.': 'Escolha pelo menos um dia.', 'Choose the first date.': 'Escolha a primeira data.', 'Fill in every time, or remove the empty one.': 'Preencha todos os horários ou remova o vazio.', 'Choose a time zone from the list.': 'Escolha um fuso horário da lista.',
  'Write up to 12 days from 1 to 31, for example 1, 15.': 'Escreva até 12 dias, de 1 a 31, por exemplo 1, 15.',
  'Your saved workflows could not be loaded.': 'Seus fluxos salvos não puderam ser carregados.',
  // Position Guardian
  'FloFi does not read the rewards of this protocol': 'O FloFi não lê as recompensas deste protocolo', 'The rewards of this account could not be read': 'As recompensas desta conta não puderam ser lidas',
  'FloFi does not read this network here': 'O FloFi não lê esta rede aqui', 'This market states no rewards': 'Este mercado não informa recompensas',
  'The fee of this pool is not fixed, or could not be read': 'A taxa desta pool não é fixa ou não pôde ser lida', 'What was traded in this pool could not be read': 'O volume negociado nesta pool não pôde ser lido',
  'The source does not state what was traded in this pool': 'A fonte não informa o volume negociado nesta pool', 'FloFi has no record of what opened this position': 'O FloFi não tem registro de como esta posição foi aberta',
  'The liquidity of this position changed since it was opened': 'A liquidez desta posição mudou desde a abertura', 'The record of this position could not be read': 'O registro desta posição não pôde ser lido',
  'The exchange rate of this currency could not be read': 'A cotação desta moeda não pôde ser lida',
  'FloFi reads this protocol but prepares no action for it.': 'O FloFi lê este protocolo, mas não prepara nenhuma ação para ele.',
  // An ended automation, used again
  'Use again': 'Usar de novo', 'New automation from an ended one': 'Nova automação a partir de uma encerrada', 'Used again as a new automation': 'Usada de novo como uma nova automação', 'Created from an ended automation': 'Criada a partir de uma automação encerrada',
  'Only an automation that ended can be used again as a new one.': 'Só uma automação encerrada pode ser usada de novo como uma nova.',
  'It would end before its first run. Choose a later end date.': 'Ela terminaria antes da primeira execução. Escolha uma data final posterior.',
});
