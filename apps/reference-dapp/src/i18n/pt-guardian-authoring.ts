// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001 (P08, P09): FloFi's one question about what a request for a Guardian leaves open, and its options (`domain/guardian-question.ts`). New keys only. */
export const portugueseGuardianAuthoring: Readonly<Record<string, string>> = Object.freeze({
  // What to watch, and with which number
  'What should FloFi watch?': 'O que o FloFi deve acompanhar?', 'Which number?': 'Qual número?', 'Which number for {0}?': 'Qual número para {0}?', 'Which number should change?': 'Qual número deve mudar?', 'Is {0} in percentage points?': '{0} são pontos percentuais?',
  'Do you mean {0}?': 'Você quis dizer {0}?', 'How much is that in US dollars?': 'Quanto é isso em dólares?', 'Above or below {0}?': 'Acima ou abaixo de {0}?', 'Up or down by {0}?': 'Subir ou cair {0}?', 'Up': 'Para cima', 'Down': 'Para baixo',
  'The loan rate or the deposit rate?': 'A taxa do empréstimo ou a do depósito?', 'Loan rate': 'Taxa do empréstimo', 'Deposit rate': 'Taxa do depósito',
  'FloFi watches the distance from $1, up or down. More than {0}?': 'O FloFi acompanha a distância de $1, para cima ou para baixo. Mais de {0}?', 'More than {0}': 'Mais de {0}',
  // For how long, and when
  'Is “{0}” about all of it, or only the last part?': '“{0}” vale para tudo ou só para a última parte?', 'All of it': 'Para tudo', 'Only the last part': 'Só para a última parte', 'It has more than one time. Say the whole condition again.': 'Ele tem mais de um tempo. Diga a condição inteira de novo.',
  'For how long, from 5 minutes to 7 days?': 'Por quanto tempo, de 5 minutos a 7 dias?', 'How often, from 5 minutes to 24 hours?': 'A cada quanto tempo, de 5 minutos a 24 horas?', 'Which days and hours?': 'Quais dias e horários?',
  'FloFi measures the change from its first check. Go on that way?': 'O FloFi mede a mudança a partir da primeira verificação. Seguir assim?', 'From the first check': 'A partir da primeira verificação',
  // One Guardian at a time
  'Write it again with only “and”, or only “or”.': 'Escreva de novo só com “e”, ou só com “ou”.', 'One Guardian compares at most {0} figures. Which ones should it keep?': 'Um Guardian compara no máximo {0} números. Quais ele deve manter?',
  'One Guardian watches one kind of position. Ask for one at a time.': 'Um Guardian acompanha um tipo de posição. Peça um por vez.', 'One for each': 'Um para cada', 'One Guardian counts one asset. Ask for one at a time.': 'Um Guardian conta um ativo. Peça um por vez.',
  'A Guardian keeps its type. Create a new one instead.': 'Um Guardian mantém o tipo. Crie um novo.',
  // What to prepare
  'What should FloFi prepare?': 'O que o FloFi deve preparar?', 'FloFi works out the amount when you open the alert. Go on without {0}?': 'O FloFi calcula o valor quando você abre o alerta. Seguir sem {0}?', 'Until which health factor or LTV?': 'Até qual fator de saúde ou LTV?', 'Until which LTV?': 'Até qual LTV?',
  'Convert into which coin?': 'Converter em qual moeda?', 'Is {0} on each side of the price, or in total?': '{0} de cada lado do preço, ou no total?', '{0} on each side': '{0} de cada lado', '{0} in total': '{0} no total',
  'How wide, in percent on each side of the price?': 'Qual largura, em porcentagem de cada lado do preço?', 'Which max price difference, from 0.01% to 3%?': 'Qual diferença máxima de preço, de 0,01% a 3%?',
  // What FloFi does not have
  'Only Aave states a health factor. What should FloFi watch instead?': 'Só a Aave informa um fator de saúde. O que o FloFi deve acompanhar no lugar?', 'FloFi does not have that figure.': 'O FloFi não tem esse número.', 'FloFi does not measure impermanent loss.': 'O FloFi não mede perda impermanente.', 'FloFi does not measure the yield of a pool.': 'O FloFi não mede o rendimento de uma pool.',
  'FloFi only watches coins pegged to the US dollar.': 'O FloFi só acompanha moedas atreladas ao dólar.',
});
