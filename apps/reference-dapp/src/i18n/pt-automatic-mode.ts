// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): "Automatic within limits". The reasons it gives are in `domain/automatic-mode.ts`, in both languages. */
export const portugueseAutomaticMode: Readonly<Record<string, string>> = {
  // Setting it up
  'Setup closed': 'Configuração encerrada',
  'Privy confirmed the permission is absent.': 'A Privy confirmou que a permissão não está ativa.',
  'FloFi fee {0} {2} · Net swap {1} {2}': 'Taxa FloFi {0} {2} · Troca líquida {1} {2}', 'FloFi fee {0} {2} per run · Net swap {1} {2}': 'Taxa FloFi {0} {2} por execução · Troca líquida {1} {2}',
  'FloFi fee included: {0} {1}.': 'Taxa FloFi incluída: {0} {1}.', 'FloFi fee and where it goes': 'taxa FloFi e para onde ela vai', 'Your automation wallet pays network fees.': 'A carteira de automação paga as taxas de rede.',
  'Estimate · FloFi fee {0} {2} · Net swap {1} {2}': 'Estimativa · Taxa FloFi {0} {2} · Troca líquida {1} {2}',
  'Highest network fee per run ({0})': 'Maior taxa de rede por execução ({0})', 'A run sets aside about {0} {1} now, and usually spends less. Above your limit it does not run.': 'Agora uma execução reserva cerca de {0} {1}, e costuma gastar menos. Acima do seu limite ela não roda.',
  'Swap exactly {0} {1} for {2} on {3}, into your wallet {4}.': 'Trocar exatamente {0} {1} por {2} na {3}, direto para a sua carteira {4}.', 'Least to receive per run ({0})': 'Mínimo a receber por execução ({0})', 'One run would bring about {0} {1} now.': 'Agora uma execução traria cerca de {0} {1}.', 'Below this it does not swap.': 'Abaixo disso ela não troca.', 'With the max price difference, a run now can meet a minimum of up to {0} {1}.': 'Com a diferença máxima de preço, uma execução agora consegue cumprir um mínimo de até {0} {1}.', 'The price could not be read now.': 'Não foi possível ler o preço agora.',
  'No run yet: one needs {0} {1}, and {2} {1} more for fees and to keep the account': 'Nenhuma execução ainda: uma precisa de {0} {1}, e mais {2} {1} para taxas e para manter a conta', 'No run yet: keep at least {0} {1} for fees and to keep the account': 'Nenhuma execução ainda: mantenha pelo menos {0} {1} para taxas e para manter a conta',
  'A run sets aside about {0} {1} now. That counts about 0.002 SOL for each token account it has to open, which the first run may. Above your limit it does not run.':
    'Agora uma execução reserva cerca de {0} {1}. Isso conta cerca de 0,002 SOL para cada conta de token que ela precisar abrir, o que pode acontecer na primeira. Acima do seu limite ela não roda.',
  'No run yet: one needs {0} {1} and up to {2} {1} for fees': 'Nenhuma execução ainda: uma precisa de {0} {1} e até {2} {1} para taxas',
  'at least {0} {1} received per run': 'pelo menos {0} {1} recebidos por execução', 'up to {0} {1} in network fees per run': 'até {0} {1} de taxa de rede por execução', 'Swap {0} {1} for {2} on {3}': 'Trocar {0} {1} por {2} na {3}', 'least you receive per execution': 'mínimo que você recebe por execução', 'max price difference from a fresh quote': 'diferença máxima de preço sobre uma cotação nova',
  'No run yet: keep at least {0} {1} for fees': 'Nenhuma execução ainda: mantenha pelo menos {0} {1} para taxas', 'Send {0} and {1} for fees to this address, on {2} only.': 'Envie {0} e {1} para as taxas para este endereço, somente na {2}.', 'Send {0} to this address, on {1} only. It also pays the fees.': 'Envie {0} para este endereço, somente na {1}. Ele também paga as taxas.',
  'Return {0} first: it needs the {1} here for its fee.': 'Devolva {0} primeiro: ele precisa do {1} daqui para a taxa.', 'Pause first. For an unfinished deposit or swap, return the token, then ETH. A transaction already sent may still settle.': 'Pause primeiro. Em um depósito ou troca não concluídos, devolva o token e depois o ETH. Uma transação já enviada ainda pode ser confirmada.',
  'Swap exactly {0} {1} for at least {2} {3}, into {4}': 'Trocar exatamente {0} {1} por pelo menos {2} {3}, para {4}',
  'To make it automatic, verify this wallet first.': 'Para torná-la automática, verifique primeiro esta carteira.', 'Verify this wallet to see and manage what runs by itself.': 'Verifique esta carteira para ver e gerenciar o que roda sozinho.',
  'It runs without asking again, from its own wallet, inside limits you sign once.': 'Ela roda sem perguntar de novo, a partir de uma carteira própria, dentro de limites que você assina uma vez.',
  'Checking if it can be automatic…': 'Verificando se ela pode ser automática…', 'FloFi will be able to do only this, without asking again:': 'O FloFi vai poder fazer só isto, sem perguntar de novo:',
  'Deposit exactly {0} {1} in Aave V3 on {2}, credited to your wallet {3}.': 'Depositar exatamente {0} {1} na Aave V3 na {2}, creditado na sua carteira {3}.', 'Send exactly {0} {1} on {2} to {3}.': 'Enviar exatamente {0} {1} na {2} para {3}.',
  'Budget ({0})': 'Orçamento ({0})', 'Budget period': 'Período do orçamento', 'Most runs (optional)': 'Máximo de execuções (opcional)', 'Runs period': 'Período das execuções', 'per day': 'por dia', 'per week': 'por semana', 'per month': 'por mês',
  'Last day': 'Último dia', 'That day included, at most one year away.': 'Esse dia incluído, em até um ano.',
  'It runs from an automation wallet: a second wallet of yours that holds only what you deposit for this automation, and pays its own network fees. That balance is the most that can ever be spent.':
    'Ela roda a partir de uma carteira de automação: uma segunda carteira sua, que guarda só o que você depositar para esta automação e paga as próprias taxas de rede. Esse saldo é o máximo que pode ser gasto.',
  'You sign the limits with a passkey. Add one on this device first.': 'Você assina os limites com uma chave de acesso. Adicione uma neste dispositivo primeiro.',
  'Create FloFi Wallet': 'Criar FloFi Wallet', 'FloFi Wallet created.': 'FloFi Wallet criada.', 'Set up and review': 'Configurar e revisar', 'Setting up…': 'Configurando…', 'Ask every time instead': 'Prefiro que pergunte sempre',
  'Preparing your automation wallet…': 'Preparando a sua carteira de automação…', 'Confirm in the FloFi Wallet window…': 'Confirme na janela da FloFi Wallet…', 'Adding the permission…': 'Adicionando a permissão…',
  'Automation wallet': 'Carteira de automação', 'Allow one automation': 'Permitir uma automação', 'Now deposit in the automation wallet. From then on it runs by itself.': 'Agora deposite na carteira de automação. A partir daí ela roda sozinha.',
  // The review
  'Send {0} {1} on {2}': 'Enviar {0} {1} na {2}', 'automation wallet {0}': 'carteira de automação {0}',
  'By the wallet service (Privy), under rules only you can change. It refuses to sign anything else:': 'Pelo serviço de carteiras (Privy), com regras que só você pode mudar. Ele se recusa a assinar qualquer outra coisa:',
  'By the balance of the automation wallet:': 'Pelo saldo da carteira de automação:', 'network': 'rede', 'token contract': 'contrato do token', 'exact action': 'ação exata', 'maximum amount per transaction': 'valor máximo por transação',
  'last day it can sign': 'último dia em que pode assinar', 'total this automation can ever spend, network fees included': 'total que esta automação pode gastar, com as taxas de rede', 'schedule or condition': 'agendamento ou condição',
  'network fee per execution': 'taxa de rede por execução', 'one execution at a time': 'uma execução por vez',
  // The wallet
  'Reading the balance…': 'Lendo o saldo…', 'The balance of the automation wallet could not be read now.': 'Não foi possível ler agora o saldo da carteira de automação.', 'Enough for': 'Dá para',
  'No run yet: one needs {0} {1}': 'Nenhuma execução ainda: cada uma precisa de {0} {1}', '1 run': '1 execução', '{0} runs': '{0} execuções', 'Refresh balance': 'Atualizar saldo', 'Return {0}': 'Devolver {0}', 'Return funds': 'Devolver fundos', '{0} {1} to your wallet': '{0} {1} para a sua carteira', 'From the automation wallet to {0}.': 'Da carteira de automação para {0}.',
  'Sent to your wallet. The balance changes when the network confirms it.': 'Enviado para a sua carteira. O saldo muda quando a rede confirmar.',
  // The list
  'No automatic automations yet.': 'Ainda não há automações automáticas.', 'Automatic automation {0}': 'Automação automática {0}', 'Stopped: finish revoking': 'Parada: conclua a revogação', 'Stopped: permission not confirmed': 'Parada: permissão não confirmada',
  'Left of the budget': 'Resta do orçamento', '{0} of {1} {2} this {3}': '{0} de {1} {2} neste período ({3})', 'Runs': 'Execuções', 'Last run': 'Última execução', 'Finish revoking': 'Concluir a revogação',
  'Revoked. FloFi can no longer sign with this wallet.': 'Revogada. O FloFi não pode mais assinar com esta carteira.', 'FloFi already stopped. The permission is still on the wallet until you take it off.': 'O FloFi já parou. A permissão continua na carteira até você retirá-la.',
  'Revoking stops FloFi at once. A transaction already sent cannot be taken back.': 'Ao revogar, o FloFi para na hora. Uma transação já enviada não volta.', 'Revoke it under Automatic within limits and create it again.': 'Revogue em Automático dentro dos limites e crie de novo.',
  'A transaction was signed and has no confirmed result yet. FloFi will not send another until this settles.': 'Uma transação foi assinada e ainda não tem resultado confirmado. O FloFi não vai enviar outra até isso se resolver.',
  'This automatic execution is retired: it ran from FloFi\'s account, and FloFi never pays your network fees. Create a new automation instead.': 'Esta execução automática foi desativada: rodava a partir da conta do FloFi, e o FloFi nunca paga as suas taxas de rede. Crie uma nova automação.',
  // Passkeys page
  'Deposit exactly {0} {1} in Aave V3, credited to {2}': 'Depositar exatamente {0} {1} na Aave V3, creditado em {2}', 'Send exactly {0} {1} to {2}': 'Enviar exatamente {0} {1} para {2}',
  'FloFi stopped using this wallet. Now take its permission off.': 'O FloFi parou de usar esta carteira. Agora retire a permissão dela.',
};
