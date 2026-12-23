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
  'No other level fits here: a condition has at most {0} parts in {1} levels.': 'Não cabe outro nível aqui: uma condição tem no máximo {0} partes em {1} níveis.',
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
  'A high APY is only a number: it says nothing about the risk of a market.': 'Um APY alto é só um número: ele não diz nada sobre o risco de um mercado.',
  'Asset or protocol': 'Ativo ou protocolo', 'Markets found': 'Mercados encontrados', 'APY not stated': 'APY não informado', '{0} APY': 'APY de {0}', 'TVL {0}': 'TVL de {0}', '{0} still available': '{0} ainda disponíveis',
  'Looking for markets on {0}…': 'Buscando mercados na {0}…', 'The markets on {0} could not be read now.': 'Os mercados na {0} não puderam ser lidos agora.', 'No market on {0} matches that name.': 'Nenhum mercado na {0} tem esse nome.',
  'None of the markets listed on {0} matches that name.': 'Nenhum dos mercados listados na {0} tem esse nome.', 'FloFi could not search for other markets now.': 'O FloFi não conseguiu buscar outros mercados agora.',
  'FloFi found no market on {0} with exactly that asset or protocol. Write one whole name, for example USDC or Aave V3.': 'O FloFi não encontrou na {0} nenhum mercado com exatamente esse ativo ou protocolo. Escreva um nome inteiro, por exemplo USDC ou Aave V3.',
  'To find others, write at least two letters or numbers, without accents or signs.': 'Para encontrar outros, escreva pelo menos duas letras ou números, sem acentos nem sinais.',
  'There are others: write an asset or a protocol to find them.': 'Existem outros: escreva um ativo ou um protocolo para encontrá-los.', 'More markets have that name than this list shows.': 'Mais mercados têm esse nome do que esta lista mostra.',
  'FloFi reads no yield market on {0}.': 'O FloFi não lê nenhum mercado de rendimento na {0}.', 'One market on {0}.': 'Um mercado na {0}.', '{1} markets on {0}, the largest first. This order is not advice.': '{1} mercados na {0}, do maior para o menor. Esta ordem não é uma recomendação.',
  'A source did not answer, so a market may be missing.': 'Uma fonte não respondeu, então pode faltar algum mercado.', 'Change {0}': 'Trocar {0}',
  // The owner's own wallet
  'Reading your wallet…': 'Lendo a sua carteira…', 'Your wallet could not be read now.': 'A sua carteira não pôde ser lida agora.', 'Choose an asset': 'Escolha um ativo', 'Choose a position': 'Escolha uma posição',
  'Only the wallet this automation belongs to is read.': 'Só a carteira dona desta automação é lida.',
  'This wallet does not use that network. Choose a token of a network it uses.': 'Esta carteira não usa essa rede. Escolha um token de uma rede que ela usa.',
  'FloFi found no position in this wallet that states this value.': 'O FloFi não encontrou nesta carteira nenhuma posição que informe este valor.',
  'Part of your wallet on {0} could not be read, so a position may be missing here.': 'Parte da sua carteira na {0} não pôde ser lida, então pode faltar alguma posição aqui.',
  'Part of your wallet on {0} could not be read, so an asset may be missing here.': 'Parte da sua carteira na {0} não pôde ser lida, então pode faltar algum ativo aqui.',
  'FloFi does not read every protocol on {0} here, so a position may be missing.': 'O FloFi não lê todos os protocolos na {0} aqui, então pode faltar alguma posição.',
  'A position with more than one deposit has no single APY, so it is not listed.': 'Uma posição com mais de um depósito não tem um APY único, então não aparece aqui.',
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
  'You can still save. A check that cannot read a value it needs changes nothing and proposes nothing.': 'Você pode salvar mesmo assim. Uma verificação que não consegue ler um valor de que precisa não muda nada e não propõe nada.',
  'The condition is met now. After you save, FloFi waits until it stops being met and is met again, and only then tells you.':
    'A condição está atingida agora. Depois de salvar, o FloFi espera ela deixar de ser atingida e ser atingida de novo, e só então avisa você.',
  'A part that has to hold for a time starts counting at the first check after you save.': 'Uma parte que precisa valer por um tempo começa a contar na primeira verificação depois de salvar.',
  'Met': 'Atingida', 'Not met': 'Não atingida', 'Not known': 'Não se sabe', 'The whole condition is met.': 'A condição inteira está atingida.', 'The whole condition is not met.': 'A condição inteira não está atingida.',
  'FloFi cannot say whether the whole condition is met, because a value it needs is not known.': 'O FloFi não consegue dizer se a condição inteira está atingida, porque um valor de que precisa não é conhecido.',
  'The part that has to hold for {0} is not counting now.': 'A parte que precisa valer por {0} não está contando agora.',
  'The part that has to hold for {0} has held for {1} at the checks so far, since {2}.': 'A parte que precisa valer por {0} valeu por {1} nas verificações até agora, desde {2}.', 'less than a minute': 'menos de um minuto',
  'Read before the last edit of this automation, so these comparisons may not be the ones it makes now.': 'Lido antes da última edição desta automação, então estas comparações podem não ser as que ela faz agora.',
  'Last values read': 'Últimos valores lidos', 'FloFi has not read this condition yet.': 'O FloFi ainda não leu esta condição.', 'What FloFi read': 'O que o FloFi leu',
  'Chainlink': 'Chainlink', 'FloFi, from the chain': 'FloFi, direto da rede', 'FloFi, from your wallet': 'FloFi, da sua carteira', 'fixture · MOCKED': 'dados de teste · MOCKED',
  // Canvas and chat
  'The condition can still be watched without a trade: create it on the Automations page and choose to be notified only.': 'A condição ainda pode ser acompanhada sem a operação: crie-a na página Automações e escolha só ser avisado.',
  'This automation has a condition the Canvas has no fields for. Change it in Automations.': 'Esta automação tem uma condição para a qual o Canvas não tem campos. Altere-a em Automações.',
  'This condition reads the wallet the automation belongs to. Its values are shown only to you, on the Automations page.': 'Esta condição lê a carteira dona da automação. Os valores são mostrados só para você, na página Automações.',
};
