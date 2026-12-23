// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: condition expressions of an automation: metric names, outcomes, refusals and why a value could not be read. */
export const portugueseAutomationConditions: Readonly<Record<string, string>> = {
  // Metrics (`automations/expression.ts` METRIC_LABEL)
  'Asset price': 'Preço de um ativo', 'Price change from a reference': 'Variação do preço desde uma referência', 'Price difference between two assets': 'Diferença de preço entre dois ativos',
  'Distance from $1': 'Distância até $1', 'Market APY': 'APY do mercado', 'Base APY, without rewards': 'APY base, sem recompensas', 'Rewards APY': 'APY de recompensas',
  'APY difference between two markets': 'Diferença de APY entre dois mercados', 'Market TVL': 'TVL do mercado', 'TVL change': 'Variação do TVL', 'Wallet balance': 'Saldo na carteira',
  'Value of a wallet balance': 'Valor de um saldo na carteira', 'Share of an asset': 'Parte de um ativo', 'Share of a network': 'Parte de uma rede', 'Value outside positions': 'Valor fora de posições',
  'Value in DeFi positions': 'Valor em posições DeFi', 'Total debt': 'Dívida total', 'Net value': 'Valor líquido', 'Position health factor': 'Fator de saúde da posição', 'Loan-to-value': 'Relação entre dívida e garantia',
  'Distance to liquidation': 'Distância até a liquidação', 'Position APY': 'APY da posição', 'Position value': 'Valor da posição', 'Fees to collect': 'Taxas a coletar',
  'Position in its price range': 'Posição dentro da faixa de preço',
  // Kind, outcomes and history
  'Condition trigger': 'Gatilho por condição', 'Edited': 'Editada', 'A value could not be read. Nothing changed': 'Um valor não pôde ser lido. Nada mudou',
  'This condition needs a newer version of FloFi. It is not checked': 'Esta condição precisa de uma versão mais nova do FloFi. Ela não é verificada',
  'read in your wallet, shown only in FloFi': 'lido na sua carteira, mostrado só no FloFi', 'Shown only in the FloFi app': 'Mostrado só no app do FloFi',
  'This condition reads your wallet, so what its checks found and the proposals they made are shown only in the FloFi app.':
    'Esta condição lê a sua carteira, então o que as verificações encontraram e as propostas que elas criaram são mostrados só no app do FloFi.',
  // Refusals
  'The condition is not met now, so FloFi prepared nothing. You can open this proposal again while it lasts, if the condition is met.':
    'A condição não está atingida agora, então o FloFi não preparou nada. Você pode abrir esta proposta de novo enquanto ela durar, se a condição for atingida.',
  'FloFi could not read every value of the condition now, so it prepared nothing. Try again in a moment.':
    'O FloFi não conseguiu ler todos os valores da condição agora, então não preparou nada. Tente de novo em instantes.',
  'This condition was saved by a newer version of FloFi and cannot be checked here.': 'Esta condição foi salva por uma versão mais nova do FloFi e não pode ser verificada aqui.',
  'This condition was made for another version of FloFi.': 'Esta condição foi feita para outra versão do FloFi.',
  'FloFi cannot read one of these values here. Remove it from the condition.': 'O FloFi não consegue ler um destes valores aqui. Remova-o da condição.',
  'FloFi cannot check one of these values. Remove it from the condition.': 'O FloFi não consegue verificar um destes valores. Remova-o da condição.',
  'Check the numbers of the condition. One is out of range, has too many decimals, or makes a comparison that is always or never true.':
    'Confira os números da condição. Um deles está fora do intervalo, tem casas decimais demais ou faz uma comparação que é sempre ou nunca verdadeira.',
  'Check what the condition compares. FloFi cannot identify one of the assets, markets or positions.': 'Confira o que a condição compara. O FloFi não consegue identificar um dos ativos, mercados ou posições.',
  'This condition is too long. Use at most 8 comparisons, in at most 4 levels.': 'Esta condição é longa demais. Use no máximo 8 comparações, em no máximo 4 níveis.',
  'Check the days and times of the condition.': 'Confira os dias e horários da condição.',
  'No check falls inside the times of this condition, so it would never be met. Check it more often, or choose a longer time.':
    'Nenhuma verificação cai dentro do horário desta condição, então ela nunca seria atingida. Verifique com mais frequência ou escolha um horário mais longo.',
  'This token stands for a lending position, not for a wallet balance. Compare the value of the position instead.':
    'Este token representa uma posição de empréstimo, não um saldo na carteira. Compare o valor da posição.',
  'A condition can be required to hold for at least one check interval and at most 7 days.': 'Uma condição pode precisar valer por no mínimo um intervalo de verificação e no máximo 7 dias.',
  'This condition reads a network your connected wallet does not use. Connect the wallet of that network.': 'Esta condição lê uma rede que a sua carteira conectada não usa. Conecte a carteira dessa rede.',
  'Only a condition can be read before it is saved.': 'Só uma condição pode ser lida antes de ser salva.',
  'This asset is not the one in your wallet. Choose it again.': 'Este ativo não é o que está na sua carteira. Escolha-o de novo.',
  'FloFi does not find this market. Choose another one.': 'O FloFi não encontra este mercado. Escolha outro.',
  'This market does not state the value you chose. Choose another one.': 'Este mercado não informa o valor que você escolheu. Escolha outro.',
  'The source of this market is not enabled here. Choose another one.': 'A fonte deste mercado não está ativada aqui. Escolha outro.',
  'There is no history of this market here, so its change cannot be checked.': 'Não há histórico deste mercado aqui, então a variação dele não pode ser verificada.',
  // Why a value could not be read
  'The price is too old': 'O preço está antigo demais', 'There is no market price': 'Não há preço de mercado', 'The price could not be read': 'O preço não pôde ser lido',
  'The market figures are too old': 'Os dados do mercado estão antigos demais', 'The source does not state this value': 'A fonte não informa este valor', 'The market was not found': 'O mercado não foi encontrado',
  'The market history has a gap': 'O histórico do mercado tem uma lacuna', 'There is no market history': 'Não há histórico do mercado', 'The market could not be read': 'O mercado não pôde ser lido',
  'Part of your wallet could not be read, so the total is not known': 'Parte da sua carteira não pôde ser lida, então o total não é conhecido',
  'Positions are read only for a verified wallet': 'As posições são lidas só para uma carteira verificada', 'The wallet has no priced assets': 'A carteira não tem ativos com preço',
  'This network is not read here': 'Esta rede não é lida aqui', 'Your wallet could not be read': 'A sua carteira não pôde ser lida',
  'The asset was not found in your wallet, and FloFi cannot confirm that the balance is zero': 'O ativo não foi encontrado na sua carteira, e o FloFi não consegue confirmar que o saldo é zero',
  'The market is too small for a reliable price': 'O mercado é pequeno demais para um preço confiável', 'This token looks like spam and has no price': 'Este token parece spam e não tem preço',
  'This position was not found in your wallet': 'Esta posição não foi encontrada na sua carteira', 'More than one position or deposit matches this, so FloFi cannot tell which one you mean': 'Mais de uma posição ou depósito corresponde a isto, então o FloFi não sabe a qual você se refere',
  'The protocol does not state this value for this position': 'O protocolo não informa este valor para esta posição', 'The position has no debt': 'A posição não tem dívida',
  'This token stands for a lending position. Compare the value of the position instead': 'Este token representa uma posição de empréstimo. Compare o valor da posição', 'The fees of this position were not read': 'As taxas desta posição não foram lidas',
  'FloFi cannot read this value here': 'O FloFi não consegue ler este valor aqui', 'This value could not be read': 'Este valor não pôde ser lido',
};
