// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the condition editor (`components/condition-editor.tsx`), what FloFi read for a condition (`components/condition-report.tsx`), what a draft
 * still misses (`domain/condition-draft.ts`) and the Automations page, Canvas card and chat proposal that show one.
 */
export const portugueseConditionEditor: Readonly<Record<string, string>> = {
  // The form
  'How many conditions': 'Quantas condições', 'One price condition': 'Uma condição de preço', 'Several conditions': 'Várias condições', 'If {0}': 'Se {0}',
  'Prepares a buy or a sell, or only tells you, when the conditions you choose are met.': 'Prepara uma compra ou uma venda, ou só avisa você, quando as condições que você escolher forem atingidas.',
  'Prepares a buy or a sell, or only tells you, when a price or several conditions you choose are met.': 'Prepara uma compra ou uma venda, ou só avisa você, quando um preço ou várias condições que você escolher forem atingidos.',
  // Cards and their controls
  'Condition {0}': 'Condição {0}', 'Group {0}': 'Grupo {0}', 'Days and times {0}': 'Dias e horários {0}', 'Days and times': 'Dias e horários',
  'How they combine': 'Como elas se combinam', 'All of these must be met': 'Todas precisam ser atingidas', 'Any one of these is enough': 'Qualquer uma já basta', 'and': 'e',
  'Move {0} up': 'Mover {0} para cima', 'Move {0} down': 'Mover {0} para baixo', '{0} moved to place {1} of {2}.': '{0} foi para a posição {1} de {2}.', '{0} removed.': '{0} saiu da condição.',
  'Add a condition': 'Adicionar condição', 'Add a group': 'Adicionar grupo', 'Add days and times': 'Adicionar dias e horários', 'Condition added.': 'Condição adicionada.', 'Group added.': 'Grupo adicionado.',
  'Days and times added.': 'Dias e horários adicionados.',
  'Not': 'Não', 'what follows must not be so.': 'o que vem a seguir não pode ser verdade.', 'Add “not”': 'Adicionar “não”', 'Add “not” to {0}': 'Adicionar “não” a {0}', '“Not” added to {0}.': '“Não” adicionado a {0}.',
  'Remove “not” from {0}': 'Remover “não” de {0}', 'Has to hold for a time': 'Precisa valer por um tempo', 'Has to hold for a time: {0}': 'Precisa valer por um tempo: {0}',
  'At every check for at least': 'Em todas as verificações por pelo menos', 'minutes': 'minutos', 'Minutes {0} has to hold': 'Minutos em que {0} precisa valer', 'Remove the time {0} has to hold': 'Remover o tempo em que {0} precisa valer',
  'This condition is as long as one can be: at most {0} comparisons, {1} parts and {2} levels.': 'Esta condição está no tamanho máximo: até {0} comparações, {1} partes e {2} níveis.',
  'At most {0} parts in {1} levels': 'No máximo {0} partes em {1} níveis',
  // Comparisons
  'What to compare': 'O que comparar', 'Yield markets': 'Mercados de rendimento', 'Your positions': 'Suas posições', 'not read here': 'não lido aqui',
  'Compared with': 'Comparado com', 'Below': 'Abaixo de', 'At or below': 'Igual ou abaixo de', 'Above': 'Acima de', 'At or above': 'Igual ou acima de', 'Is': 'Está',
  'Out of its price range': 'Fora da faixa de preço', 'In its price range': 'Dentro da faixa de preço',
  'Threshold': 'Limite', 'Threshold (%)': 'Limite (%)', 'Threshold (percentage points)': 'Limite (pontos percentuais)', 'Threshold ({0})': 'Limite ({0})', 'Over how many days': 'Em quantos dias',
  'A minus sign means a fall: “at or below -5” is a fall of at least 5%.': 'O sinal de menos indica queda: “igual ou abaixo de -5” é uma queda de pelo menos 5%.',
  'A minus sign means that the first one is lower.': 'O sinal de menos indica que o primeiro é menor.', '{0}:': '{0}:',
  // Markets
  'First market': 'Primeiro mercado', 'Second market': 'Segundo mercado', 'One market': 'Um mercado', 'The highest APY FloFi can use': 'O maior APY que o FloFi pode usar', '{0}, by name': '{0}, pelo nome',
  'Asset to deposit': 'Ativo a depositar', 'Networks (none chosen: all of them)': 'Redes (nenhuma escolhida: todas)', 'Leave out {0}': 'Deixar de fora {0}',
  'A higher APY is not a safer one.': 'APY alto não é sinônimo de segurança.',
  'Asset or protocol': 'Ativo ou protocolo', 'Markets found': 'Mercados encontrados', 'APY not stated': 'APY não informado', '{0} APY': 'APY de {0}', 'TVL {0}': 'TVL de {0}', '{0} still available': '{0} ainda disponíveis',
  'Looking for markets on {0}…': 'Buscando mercados na {0}…', 'The markets on {0} could not be read now.': 'Os mercados na {0} não puderam ser lidos agora.', 'No market on {0} matches that name.': 'Nenhum mercado na {0} tem esse nome.',
  'None of the markets listed on {0} matches that name.': 'Nenhum dos mercados listados na {0} tem esse nome.', 'FloFi could not search for other markets now.': 'O FloFi não conseguiu buscar outros mercados agora.',
  'No market on {0} with that asset or protocol. Write one whole name, for example USDC.': 'Nenhum mercado na {0} com esse ativo ou protocolo. Escreva um nome inteiro, por exemplo USDC.',
  'Write at least two letters or numbers.': 'Escreva pelo menos duas letras ou números.',
  'Write an asset or a protocol to find others.': 'Escreva um ativo ou um protocolo para encontrar outros.', 'More markets have that name than this list shows.': 'Mais mercados têm esse nome do que esta lista mostra.',
  'FloFi reads no yield market on {0}.': 'O FloFi não lê nenhum mercado de rendimento na {0}.', 'One market on {0}.': 'Um mercado na {0}.', '{1} markets on {0}, largest first.': '{1} mercados na {0}, do maior para o menor.',
  'Some markets could not be read now.': 'Alguns mercados não puderam ser lidos agora.', 'Change {0}': 'Trocar {0}',
  // The owner's own wallet
  'Reading your wallet…': 'Lendo a sua carteira…', 'Your wallet could not be read now.': 'A sua carteira não pôde ser lida agora.', 'Choose an asset': 'Escolha um ativo', 'Choose a position': 'Escolha uma posição',
  'This wallet does not use that network. Choose a token of a network it uses.': 'Esta carteira não usa essa rede. Escolha um token de uma rede que ela usa.',
  'FloFi found no position in this wallet that states this value.': 'O FloFi não encontrou nesta carteira nenhuma posição que informe este valor.',
  'Part of your wallet on {0} could not be read now.': 'Parte da sua carteira na {0} não pôde ser lida agora.',
  'Some protocols on {0} are not read here.': 'Alguns protocolos na {0} não são lidos aqui.',
  'Positions with more than one deposit are not listed.': 'Posições com mais de um depósito não aparecem aqui.',
  'not this wallet’s network': 'não é uma rede desta carteira',
  'The wallet this automation belongs to does not use that network. Choose something of this wallet, or remove this condition.': 'A carteira dona desta automação não usa essa rede. Escolha algo desta carteira ou remova esta condição.',
  // Days and times
  'Days': 'Dias', 'Until midnight': 'Até a meia-noite', 'In this time zone: {0}': 'Neste fuso horário: {0}',
  // The sentence and what is missing
  'What FloFi will evaluate': 'O que o FloFi vai avaliar', '“…” marks what is still missing.': '“…” marca o que ainda falta.', 'Read from: {0}': 'Lido de: {0}', 'Read from': 'Lido de',
  'Some parts of the condition are not complete yet.': 'Algumas partes da condição ainda não estão completas.', 'Add at least one condition besides the days and times.': 'Adicione pelo menos uma condição além dos dias e horários.',
  'A group needs at least two conditions. Add one, or remove the group.': 'Um grupo precisa de pelo menos duas condições. Adicione uma ou remova o grupo.',
  'Choose the token.': 'Escolha o token.', 'Choose the market.': 'Escolha o mercado.', 'Choose the position.': 'Escolha a posição.', 'Choose the network.': 'Escolha a rede.', 'Choose the asset.': 'Escolha o ativo.',
  'Choose two different sides to compare.': 'Escolha dois lados diferentes para comparar.', 'Enter a number.': 'Digite um número.', 'Enter the reference price.': 'Digite o preço de referência.',
  'Enter a number of days from 1 to 365.': 'Digite um número de dias de 1 a 365.',
  'Write the number with a point for decimals and nothing between thousands, for example 1234.5.': 'Escreva o número com ponto para os decimais e nada entre os milhares, por exemplo 1234.5.',
  'This condition was saved by a newer version of FloFi. It cannot be edited here.': 'Esta condição foi salva por uma versão mais nova do FloFi. Ela não pode ser editada aqui.',
  // What was read
  'Values now': 'Valores agora', 'Read again': 'Ler de novo', 'Reading the values now…': 'Lendo os valores agora…', 'FloFi could not read the values now.': 'O FloFi não conseguiu ler os valores agora.',
  'One of these values cannot be read now.': 'Um destes valores não pode ser lido agora.', '{0} of these values cannot be read now.': '{0} destes valores não podem ser lidos agora.',
  'You can still save.': 'Você pode salvar mesmo assim.',
  'Already met now: FloFi tells you the next time it becomes true.': 'Já atingida agora: o FloFi avisa na próxima vez que ela se tornar verdade.',
  'The time starts counting after you save.': 'O tempo começa a contar depois de salvar.',
  'Met': 'Atingida', 'Not met': 'Não atingida', 'Not known': 'Não se sabe', 'The whole condition is met.': 'A condição inteira está atingida.', 'The whole condition is not met.': 'A condição inteira não está atingida.',
  'Not known now: a value is missing.': 'Não se sabe agora: falta um valor.',
  'The part that has to hold for {0} is not counting now.': 'A parte que precisa valer por {0} não está contando agora.',
  'The part that has to hold for {0} has held for {1} at the checks so far, since {2}.': 'A parte que precisa valer por {0} valeu por {1} nas verificações até agora, desde {2}.', 'less than a minute': 'menos de um minuto',
  'Read before the last edit.': 'Lido antes da última edição.',
  'Last values read': 'Últimos valores lidos', 'FloFi has not read this condition yet.': 'O FloFi ainda não leu esta condição.', 'What FloFi read': 'O que o FloFi leu',
  'Chainlink': 'Chainlink', 'FloFi, from the chain': 'FloFi, direto da rede', 'FloFi, from your wallet': 'FloFi, da sua carteira', 'fixture · MOCKED': 'dados de teste · MOCKED',
  // Canvas and chat
  'You can still create it on the Automations page as an alert only.': 'Você ainda pode criá-la na página Automações só como alerta.',
  'This automation has a condition the Canvas has no fields for. Change it in Automations.': 'Esta automação tem uma condição para a qual o Canvas não tem campos. Altere-a em Automações.',
};
