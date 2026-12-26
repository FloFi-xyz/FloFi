// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): "Automatic within limits". The reasons it gives are in `domain/automatic-mode.ts`, in both languages. */
export const portugueseAutomaticMode: Readonly<Record<string, string>> = {
  'Routines that prepare proposals for you to sign, or run by themselves within limits you signed.': 'Rotinas que preparam propostas para você assinar, ou rodam sozinhas dentro de limites que você assinou.',
  // Setting it up
  'To make it automatic, verify this wallet first.': 'Para torná-la automática, verifique primeiro esta carteira.', 'Verify this wallet to see and manage what runs by itself.': 'Verifique esta carteira para ver e gerenciar o que roda sozinho.',
  'It runs without asking again, from its own wallet, inside limits you sign once.': 'Ela roda sem perguntar de novo, a partir de uma carteira própria, dentro de limites que você assina uma vez.',
  'Checking if it can be automatic…': 'Verificando se ela pode ser automática…', 'FloFi will be able to do only this, without asking again:': 'O FloFi vai poder fazer só isto, sem perguntar de novo:',
  'Deposit exactly {0} {1} in Aave V3 on {2}, credited to your wallet {3}.': 'Depositar exatamente {0} {1} na Aave V3 na {2}, creditado na sua carteira {3}.', 'Send exactly {0} {1} on {2} to {3}.': 'Enviar exatamente {0} {1} na {2} para {3}.',
  'Budget ({0})': 'Orçamento ({0})', 'Budget period': 'Período do orçamento', 'Most runs (optional)': 'Máximo de execuções (opcional)', 'Runs period': 'Período das execuções', 'per day': 'por dia', 'per week': 'por semana', 'per month': 'por mês',
  'Highest network fee per run (ETH)': 'Maior taxa de rede por execução (ETH)', 'A run sets aside about {0} ETH now, and usually spends less. Above your limit it does not run.': 'Agora uma execução reserva cerca de {0} ETH, e costuma gastar menos. Acima do seu limite ela não roda.',
  'Last day': 'Último dia', 'That day included, at most one year away.': 'Esse dia incluído, em até um ano.',
  'It runs from an automation wallet: a second wallet of yours that holds only what you deposit for this automation, and pays its own network fees. That balance is the most that can ever be spent.':
    'Ela roda a partir de uma carteira de automação: uma segunda carteira sua, que guarda só o que você depositar para esta automação e paga as próprias taxas de rede. Esse saldo é o máximo que pode ser gasto.',
  'You sign the limits with a passkey. Add one on this device first.': 'Você assina os limites com uma chave de acesso. Adicione uma neste dispositivo primeiro.',
  'Create FloFi Wallet': 'Criar FloFi Wallet', 'FloFi Wallet created.': 'FloFi Wallet criada.', 'Set up and review': 'Configurar e revisar', 'Setting up…': 'Configurando…', 'Ask every time instead': 'Prefiro que pergunte sempre',
  'Preparing your automation wallet…': 'Preparando a sua carteira de automação…', 'Confirm in the FloFi Wallet window…': 'Confirme na janela da FloFi Wallet…', 'Adding the permission…': 'Adicionando a permissão…',
  'Automation wallet': 'Carteira de automação', 'Allow one automation': 'Permitir uma automação', 'Now deposit in the automation wallet. From then on it runs by itself.': 'Agora deposite na carteira de automação. A partir daí ela roda sozinha.',
  // The review
  'Send {0} {1} on {2}': 'Enviar {0} {1} na {2}', 'Deposit {0} {1} in Aave V3 on {2}': 'Depositar {0} {1} na Aave V3 na {2}',
  'up to {0} ETH in network fees per run': 'até {0} ETH de taxa de rede por execução', 'automation wallet {0}': 'carteira de automação {0}',
  'By the wallet service (Privy), under rules only you can change. It refuses to sign anything else:': 'Pelo serviço de carteiras (Privy), com regras que só você pode mudar. Ele se recusa a assinar qualquer outra coisa:',
  'By the balance of the automation wallet:': 'Pelo saldo da carteira de automação:', 'network': 'rede', 'token contract': 'contrato do token', 'exact action': 'ação exata', 'maximum amount per transaction': 'valor máximo por transação',
  'last day it can sign': 'último dia em que pode assinar', 'total this automation can ever spend, network fees included': 'total que esta automação pode gastar, com as taxas de rede', 'schedule or condition': 'agendamento ou condição',
  'network fee per execution': 'taxa de rede por execução', 'one execution at a time': 'uma execução por vez',
  // The wallet
  'Reading the balance…': 'Lendo o saldo…', 'The balance of the automation wallet could not be read now.': 'Não foi possível ler agora o saldo da carteira de automação.', 'Enough for': 'Dá para',
  'No run yet: one needs {0} {1}': 'Nenhuma execução ainda: cada uma precisa de {0} {1}', 'No run yet: keep at least {0} ETH for fees': 'Nenhuma execução ainda: mantenha pelo menos {0} ETH para taxas', '1 run': '1 execução', '{0} runs': '{0} execuções',
  'Send {0} and ETH for fees to this address, on {1} only.': 'Envie {0} e ETH para as taxas para este endereço, somente na {1}.', 'Refresh balance': 'Atualizar saldo', 'Return {0}': 'Devolver {0}', 'Return funds': 'Devolver fundos',
  'Return {0} first: it needs this ETH for its fee.': 'Devolva {0} primeiro: ele precisa deste ETH para a taxa.', '{0} {1} to your wallet': '{0} {1} para a sua carteira', 'From the automation wallet to {0}.': 'Da carteira de automação para {0}.',
  'Sent to your wallet. The balance changes when the network confirms it.': 'Enviado para a sua carteira. O saldo muda quando a rede confirmar.',
  // The list
  'No automatic automations yet.': 'Ainda não há automações automáticas.', 'Automatic automation {0}': 'Automação automática {0}', 'Stopped: finish revoking': 'Parada: conclua a revogação', 'Stopped: permission not confirmed': 'Parada: permissão não confirmada',
  'Ended': 'Terminada', 'Left of the budget': 'Resta do orçamento', '{0} of {1} {2} this {3}': '{0} de {1} {2} neste período ({3})', 'Runs': 'Execuções', 'Last run': 'Última execução', 'Finish revoking': 'Concluir a revogação',
  'Revoked. FloFi can no longer sign with this wallet.': 'Revogada. O FloFi não pode mais assinar com esta carteira.', 'FloFi already stopped. The permission is still on the wallet until you take it off.': 'O FloFi já parou. A permissão continua na carteira até você retirá-la.',
  'Revoking stops FloFi at once. A transaction already sent cannot be taken back.': 'Revogar para o FloFi na hora. Uma transação já enviada não volta.', 'Revoke it under Automatic within limits and create it again.': 'Revogue em Automático dentro dos limites e crie de novo.',
  'A transaction was signed and has no confirmed result yet. FloFi will not send another until this settles.': 'Uma transação foi assinada e ainda não tem resultado confirmado. O FloFi não vai enviar outra até isso se resolver.',
  'This automatic execution is retired: it ran from FloFi\'s account, and FloFi never pays your network fees. Create a new automation instead.': 'Esta execução automática foi desativada: rodava a partir da conta do FloFi, e o FloFi nunca paga as suas taxas de rede. Crie uma nova automação.',
  // Passkeys page
  'Deposit exactly {0} {1} in Aave V3, credited to {2}': 'Depositar exatamente {0} {1} na Aave V3, creditado em {2}', 'Send exactly {0} {1} to {2}': 'Enviar exatamente {0} {1} para {2}',
  'FloFi stopped using this wallet. Now take its permission off.': 'O FloFi parou de usar esta carteira. Agora retire a permissão dela.',
};
