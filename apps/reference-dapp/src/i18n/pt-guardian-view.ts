// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: Guardians as every surface shows them (`domain/guardian-view.ts`): attention, times, what was not read and what a refused change says. New keys only. */
export const portugueseGuardianView: Readonly<Record<string, string>> = Object.freeze({
  // Attention and alerts
  'Action available': 'Ação disponível', 'No longer held': 'Fora da carteira', 'No reading': 'Sem leitura', 'Wallet removed': 'Carteira removida', 'No alerts': 'Sem alertas', 'FloFi and Telegram': 'FloFi e Telegram',
  'FloFi, and Telegram for some wallets': 'FloFi, e Telegram em algumas carteiras', 'What this Guardian watched is no longer in the wallet.': 'O que este Guardian acompanhava não está mais na carteira.',
  'FloFi could not read this in the last checks. It keeps trying.': 'O FloFi não conseguiu ler isto nas últimas verificações. Ele continua tentando.',
  'This wallet left your account, so FloFi stopped watching it.': 'Esta carteira saiu da sua conta, então o FloFi parou de acompanhá-la.',
  // Figures and times
  'no debt': 'sem dívida', 'full range': 'faixa inteira', 'just now': 'agora', '{0} min ago': 'há {0} min', '1 day ago': 'há 1 dia', 'in a moment': 'em instantes', 'in {0} min': 'em {0} min', 'in {0} h': 'em {0} h', 'in {0} days': 'em {0} dias', 'Not checked yet': 'Ainda não verificado',
  // What is missing
  'The list of your wallets could not be read.': 'A lista das suas carteiras não pôde ser lida.', 'Wallet {0} could not be read.': 'A carteira {0} não pôde ser lida.', '{0} wallets could not be read.': '{0} carteiras não puderam ser lidas.',
  '1 more wallet is not shown.': 'Mais 1 carteira não aparece aqui.', '{0} more wallets are not shown.': 'Mais {0} carteiras não aparecem aqui.',
  'Part of what it watches could not be read in the last check.': 'Parte do que ele acompanha não pôde ser lida na última verificação.',
  'Not followed here: {0}. A Guardian follows a limited number in each wallet, and a pool position only when its value is known.': 'Fora do acompanhamento: {0}. Um Guardian acompanha um número limitado em cada carteira, e uma posição em pool só quando o valor dela é conhecido.',
  'Two price sources disagree': 'Duas fontes de preço discordam', 'There is no other market to compare with': 'Não há outro mercado para comparar', 'No other market qualifies now': 'Nenhum outro mercado atende aos critérios agora', 'no other market qualifies now': 'nenhum outro mercado atende aos critérios agora', 'The position was liquidated': 'A posição foi liquidada',
  'Your positions could not be read': 'Suas posições não puderam ser lidas', 'The last reading is too old': 'A última leitura é antiga demais', 'The position is empty': 'A posição está vazia', 'The position covers the full range': 'A posição cobre a faixa inteira',
  'FloFi could not read which deposits back the loan': 'O FloFi não conseguiu ler quais depósitos garantem o empréstimo', 'The price range could not be read': 'A faixa de preço não pôde ser lida', 'The pool TVL could not be read': 'O TVL da pool não pôde ser lido',
  'The prices of the loan are too old': 'Os preços do empréstimo são antigos demais', 'Only the fees recorded so far are known': 'Só se conhecem as taxas registradas até agora', 'The source does not state the available liquidity': 'A fonte não informa a liquidez disponível', 'The source does not state the TVL of this market': 'A fonte não informa o TVL deste mercado',
  'FloFi has no lending market for this asset': 'O FloFi não tem mercado de empréstimo para este ativo', 'The source does not state the size of this market': 'A fonte não informa o tamanho deste mercado', 'FloFi does not follow the peg of this coin': 'O FloFi não acompanha a paridade desta moeda',
  'This balance cannot be spent': 'Este saldo não pode ser gasto', 'FloFi could not read what your open workflows need': 'O FloFi não conseguiu ler o que os seus fluxos abertos precisam', 'The gas reserve of this network is not known': 'A reserva de gás desta rede não é conhecida',
  'FloFi is reading many wallets now and will try again soon': 'O FloFi está lendo muitas carteiras agora e vai tentar de novo em breve', 'The position is no longer in the wallet': 'A posição não está mais na carteira',
  'This wallet left your account': 'Esta carteira saiu da sua conta', 'FloFi could not confirm that this wallet is still in your account': 'O FloFi não conseguiu confirmar que esta carteira ainda está na sua conta',
  // Refused changes (some of them said by the shared `automations/explain.ts` too)
  'This Guardian was made for another version of FloFi.': 'Este Guardian foi feito para outra versão do FloFi.', 'Choose again what this Guardian watches.': 'Escolha de novo o que este Guardian acompanha.',
  'This Guardian cannot check that value. Choose another one.': 'Este Guardian não consegue verificar esse valor. Escolha outro.', 'Choose again what this Guardian prepares.': 'Escolha de novo o que este Guardian prepara.',
  'Edit this Guardian on the Agents page.': 'Edite este Guardian na página Agentes.', 'This Guardian no longer exists.': 'Este Guardian não existe mais.', 'This Guardian was deleted.': 'Este Guardian foi excluído.', 'This Guardian ended.': 'Este Guardian foi encerrado.',
  'A saved Guardian keeps its type. Create a new one instead.': 'Um Guardian salvo mantém o tipo. Crie um novo.', 'This Guardian changed in the meantime. Try again.': 'Este Guardian mudou nesse meio-tempo. Tente de novo.',
  'This wallet reached its limit of automations and Guardians. Delete one to add another.': 'Esta carteira chegou ao limite de automações e Guardians. Exclua um para adicionar outro.',
  'Too many readings of this wallet in the last hour. Try again later.': 'Muitas leituras desta carteira na última hora. Tente mais tarde.', 'This Guardian cannot be edited here. Create a new one instead.': 'Este Guardian não pode ser editado aqui. Crie um novo.',
  'This Guardian was already created with other settings.': 'Este Guardian já foi criado com outras configurações.', 'This position was not found in this wallet.': 'Esta posição não foi encontrada nesta carteira.',
  'FloFi can use no other market for this asset, so there is nothing to compare.': 'O FloFi não pode usar outro mercado para este ativo, então não há o que comparar.',
  'Choose a wallet for this Guardian.': 'Escolha uma carteira para este Guardian.', 'A Guardian covers at most {0} wallets.': 'Um Guardian cobre no máximo {0} carteiras.',
  'Nothing this Guardian watches can be in this wallet.': 'Nada do que este Guardian acompanha pode estar nesta carteira.', 'The condition does not hold now, so nothing was prepared.': 'A condição não vale agora, então nada foi preparado.',
  'This condition is too long. Use at most {0} comparisons.': 'Esta condição é longa demais. Use no máximo {0} comparações.', 'This alert is over.': 'Este alerta acabou.', 'Resume this Guardian first.': 'Retome este Guardian primeiro.',
  'Verify this wallet to continue.': 'Verifique esta carteira para continuar.', 'Another change is still being saved.': 'Outra mudança ainda está sendo salva.',
  'The account changed. Open the page again.': 'A conta mudou. Abra a página de novo.', 'Guardians are unavailable right now. Try again in a moment.': 'Os Guardians estão indisponíveis agora. Tente de novo em instantes.',
  'Guardians are not available on this deployment.': 'Os Guardians não estão disponíveis nesta instalação.', 'Saved. The Telegram choice could not be changed.': 'Salvo. A opção do Telegram não pôde ser alterada.',
});
