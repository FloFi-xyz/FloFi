// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the Editor's "Run workflow" (the shared workflow run started from the Canvas) and its approval wording. */
export const portugueseEditorRuns: Readonly<Record<string, string>> = {
  'Run workflow': 'Executar fluxo', 'Run the whole workflow': 'Executar o fluxo inteiro', 'Starting workflow run…': 'Iniciando a execução do fluxo…',
  'Runs all {0} steps in order on FloFi\'s approval page: confirm each step in your wallet, or authorize them in groups with your own wallet where it can batch them. Nothing is signed here.':
    'Executa as {0} etapas em ordem na página de aprovação do FloFi: confirme cada etapa na sua carteira ou autorize-as em grupos com a sua própria carteira, quando ela puder agrupá-las. Nada é assinado aqui.',
  'Signed once the balance that pays for it is complete.': 'Assinada quando o saldo que a paga estiver completo.',
  'This plan was already started.': 'Este plano já foi iniciado.',
  'Choose Run workflow: this plan is simulated and signed as a whole.': 'Escolha Executar fluxo: este plano é simulado e assinado por inteiro.',
  'Another open plan already uses this balance. Finish or end it, or ask for a new plan.': 'Outro plano aberto já usa este saldo. Conclua ou encerre o outro, ou peça um novo plano.',
  'Your balances do not cover the network fees of this plan.': 'Seus saldos não cobrem as taxas de rede deste plano.',
  'FloFi could not check the network fees of this plan now. Try again.': 'A FloFi não conseguiu conferir as taxas de rede deste plano agora. Tente de novo.',
  'You have more than one Kamino Lend account. Prepare this plan in the FloFi app and choose one.': 'Você tem mais de uma conta na Kamino Lend. Prepare este plano no app do FloFi e escolha uma.',
  'This wallet has no Kamino Lend account to repay.': 'Esta carteira não tem conta na Kamino Lend para pagar.',
  'Step {0}: this wallet has no Kamino Lend account to repay.': 'Etapa {0}: esta carteira não tem conta na Kamino Lend para pagar.',
  'Checking your Kamino Lend accounts…': 'Verificando suas contas da Kamino Lend…',
  'Step {0}: choose the Kamino Lend account on its card. You have more than one.': 'Etapa {0}: escolha a conta da Kamino Lend no cartão. Você tem mais de uma.',
  'Step {0}: FloFi cannot use this Kamino Lend account. Choose another market.': 'Etapa {0}: o FloFi não consegue usar esta conta da Kamino Lend. Escolha outro mercado.',
  'Step {0}: FloFi could not check your Kamino Lend accounts. It will check again shortly.': 'Etapa {0}: o FloFi não conseguiu verificar suas contas da Kamino Lend. Vai verificar de novo em instantes.',
  'FloFi cannot use this Kamino Lend account.': 'O FloFi não consegue usar esta conta da Kamino Lend.',
  'FloFi could not check your Kamino Lend accounts now. Try again.': 'O FloFi não conseguiu conferir suas contas da Kamino Lend agora. Tente de novo.',
  'Your balances do not cover this plan. Ask for a new one.': 'Seus saldos não cobrem este plano. Peça um novo.',
  'FloFi could not read your balances now. Ask for a new plan.': 'O FloFi não conseguiu ler seus saldos agora. Peça um novo plano.',
  // BUILD-FLOFI-UFA-006: a plan is held to what was agreed, and what became worse is asked about.
  'This changed since you authorized it': 'Isto mudou desde a sua autorização', 'Step {0}, network fee at most': 'Etapa {0}, taxa de rede de no máximo', 'Step {0}, you receive at least': 'Etapa {0}, você recebe no mínimo', 'was': 'era',
  'Connect the wallets this plan uses.': 'Conecte as carteiras deste plano.', 'One of its steps cannot run in this plan.': 'Uma das etapas não pode rodar neste plano.', 'Your limit, fees included': 'Seu limite, com as taxas', 'may be exceeded': 'pode ser ultrapassado', 'This plan changed. Review it again.': 'Este plano mudou. Revise de novo.',
  'The fees of this plan are out of date. Ask for it again.': 'As taxas deste plano estão desatualizadas. Peça o plano de novo.', 'This plan is too long to authorize at once. Split it.': 'Este plano é longo demais para uma só autorização. Divida-o.',
  'Connect the wallets this plan was authorized with.': 'Conecte as carteiras com que este plano foi autorizado.', 'Nothing was signed.': 'Nada foi assinado.',
  'This step no longer matches what you authorized, so your wallet was not asked. End this workflow and ask for a new plan.': 'Esta etapa não é mais o que você autorizou, então sua carteira não foi chamada. Encerre este fluxo e peça um novo plano.',
  'Fix the workflow on the Canvas before running it.': 'Corrija o fluxo no Canvas antes de executá-lo.',
  'Simulate the workflow before running it.': 'Simule o fluxo antes de executá-lo.',
  'The workflow changed after it was simulated. Simulate it again to run it.': 'O fluxo mudou depois de ser simulado. Simule-o de novo para executá-lo.',
  'The simulation is no longer current. Simulate the workflow again to run it.': 'A simulação já não está atual. Simule o fluxo de novo para executá-lo.',
  'FloFi could not start this workflow run ({0}). Nothing was authorized.': 'O FloFi não conseguiu iniciar a execução deste fluxo ({0}). Nada foi autorizado.',
  'Sign in to FloFi to run this workflow from the Editor.': 'Entre no FloFi para executar este fluxo a partir do Editor.',
  'Running a whole workflow is not enabled on this FloFi deployment.': 'Executar um fluxo inteiro não está ativado nesta instalação do FloFi.',
  'Step {0} cannot run as part of a workflow run yet. Execute this workflow step by step here instead.':
    'A etapa {0} ainda não pode ser executada numa execução de fluxo. Execute este fluxo etapa por etapa aqui.',
  'Step {0} is not exactly what FloFi would run for it. Execute this workflow step by step here instead.':
    'A etapa {0} não é exatamente o que o FloFi executaria para ela. Execute este fluxo etapa por etapa aqui.',
  'Too many workflow runs were started recently. Try again later.': 'Foram iniciadas muitas execuções de fluxo recentemente. Tente de novo mais tarde.',
  'Too many workflow runs are waiting for you. Open or finish one of them first.': 'Há muitas execuções de fluxo à sua espera. Abra ou conclua uma delas primeiro.',
  'FloFi\'s review blocks this workflow. Fix it on the Canvas first.': 'A revisão do FloFi bloqueia este fluxo. Corrija-o primeiro no Canvas.',
  'This workflow uses a test network. FloFi runs on mainnets only.': 'Este fluxo usa uma rede de teste. O FloFi funciona apenas em mainnets.',
  // The approval page, for a workflow the owner started from their own Editor.
  'Started by you from the FloFi Editor. It is not financial advice; you decide, and only your wallet can sign.':
    'Iniciado por você no Editor do FloFi. Não é aconselhamento financeiro; você decide, e só a sua carteira pode assinar.',
  'This wallet does not belong to the FloFi account that started this workflow. Connect one of that account\'s wallets.':
    'Esta carteira não pertence à conta FloFi que iniciou este fluxo. Conecte uma das carteiras dessa conta.',
  'Getting the workflow you started in the Editor…': 'Obtendo o fluxo que você iniciou no Editor…',
  'Build the workflow again in the FloFi Editor and choose Run workflow.': 'Monte o fluxo de novo no Editor do FloFi e escolha Executar fluxo.',
};
