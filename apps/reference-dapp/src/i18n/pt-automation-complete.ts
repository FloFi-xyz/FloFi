// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: calendars (monthly, every two weeks, chosen days and times), an ended automation used again, and the actions and conditions
 * automations gained. New keys only.
 */
export const portugueseAutomationComplete: Readonly<Record<string, string>> = Object.freeze({
  // Calendars
  'Every two weeks': 'A cada duas semanas', 'Every month': 'Todo mês', 'Chosen days and times': 'Dias e horários à escolha', 'First date': 'Primeira data', 'Day of the month': 'Dia do mês',
  'Of the week': 'Da semana', 'Of the month': 'Do mês', 'Weekdays': 'Dias da semana', 'Days of the month': 'Dias do mês', 'Write days from 1 to 31, for example 1, 15.': 'Escreva dias de 1 a 31, por exemplo 1, 15.',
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
  // An ended automation, used again
  'Use again': 'Usar de novo', 'New automation from an ended one': 'Nova automação a partir de uma encerrada', 'Used again as a new automation': 'Usada de novo como uma nova automação', 'Created from an ended automation': 'Criada a partir de uma automação encerrada',
  'Only an automation that ended can be used again as a new one.': 'Só uma automação encerrada pode ser usada de novo como uma nova.',
  'It would end before its first run. Choose a later end date.': 'Ela terminaria antes da primeira execução. Escolha uma data final posterior.',
});
