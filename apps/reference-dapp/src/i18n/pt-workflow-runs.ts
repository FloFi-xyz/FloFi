// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-CHAT-E2E-001: a multi-step workflow on the approval page — its steps, the authorization mode and partial completion. */
export const portugueseWorkflowRuns: Readonly<Record<string, string>> = {
  'Workflow steps': 'Etapas do fluxo', '{0}-step workflow': 'Fluxo de {0} etapas', 'Step {0}': 'Etapa {0}',
  'Waiting': 'Em espera', 'Ready for your signature': 'Pronta para a sua assinatura', 'In your wallet': 'Na sua carteira', 'Authorized': 'Autorizada',
  // A user-funded step is worded by its group (the Editor and /approve; 'Waiting for your wallet' is translated in pt-delegation.ts): never
  // "Authorized" for a group nothing was signed for.
  'Signed in your wallet': 'Assinada na sua carteira', 'Not signed': 'Não assinada',
  'Reconciled': 'Reconciliada', 'Failed': 'Falhou', 'Outcome pending': 'Resultado pendente', 'Not run': 'Não executada', 'Stopped before submission': 'Parada antes do envio',
  'Choose how to authorize': 'Escolha como autorizar', 'Running': 'Em execução', 'Completed': 'Concluído', 'Partially completed': 'Parcialmente concluído',
  'Needs attention': 'Requer atenção', 'Ended': 'Encerrado', 'Expired': 'Expirado',
  'Swap': 'Trocar', 'Bridge': 'Transferir entre redes', 'Supply': 'Depositar', 'Borrow': 'Pedir emprestado', 'Repay': 'Reembolsar', 'Withdraw': 'Levantar',
  'Add liquidity': 'Adicionar liquidez', 'Transfer': 'Transferir', 'Lending composition': 'Composição de empréstimo',
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: one wallet authorization of exact workflow grants.
  'Authorized once with your wallet': 'Autorizado uma vez com a sua carteira',
  'Authorize the whole workflow once ({0} wallet signatures, one per network)': 'Autorizar o fluxo inteiro uma vez ({0} assinaturas da carteira, uma por rede)',
  'One-time setup: your wallet must be a MetaMask smart account on each network (EIP-7702).': 'Configuração única: sua carteira precisa ser uma conta inteligente MetaMask em cada rede (EIP-7702).',
  'Your wallet signs exactly these calls, once, on each network. FloFi can execute nothing else with this authorization, each call at most once, until it expires. Your wallet is not asked again.':
    'Sua carteira assina exatamente estas chamadas, uma vez, em cada rede. A FloFi não pode executar mais nada com esta autorização, cada chamada no máximo uma vez, até ela expirar. Sua carteira não é solicitada de novo.',
  'executor {0}': 'executor {0}', 'valid until {0}': 'válida até {0}',
  'Sign once in my wallet': 'Assinar uma vez na minha carteira', 'Sign once in my wallet ({0} networks)': 'Assinar uma vez na minha carteira ({0} redes)',
  'Approve exactly {0} {1} to the Aave V3 Pool': 'Aprovar exatamente {0} {1} para o Pool do Aave V3',
  'Approve exactly {0} {1} to the Uniswap v3 router': 'Aprovar exatamente {0} {1} para o roteador do Uniswap v3',
  'Swap exactly {0} {1} for at least {2} {3} (Uniswap v3, 0.05%)': 'Trocar exatamente {0} {1} por pelo menos {2} {3} (Uniswap v3, 0,05%)',
  'Supply exactly {0} {1} to Aave V3 for this wallet': 'Depositar exatamente {0} {1} no Aave V3 para esta carteira',
  'Borrow exactly {0} {1} from Aave V3 at the variable rate, for this wallet': 'Tomar emprestado exatamente {0} {1} do Aave V3 à taxa variável, para esta carteira',
  'A step depends on an amount that cannot be fixed on chain when you sign (for example after a bridge).': 'Uma etapa depende de um valor que não pode ser fixado on-chain quando você assina (por exemplo, após uma ponte).',
  'Solana steps cannot be authorized once yet: confirm each step in your wallet.': 'Etapas na Solana ainda não podem ser autorizadas de uma vez: confirme cada etapa na sua carteira.',
  'This network has no verified delegation framework yet.': 'Esta rede ainda não tem um framework de delegação verificado.',
  'A swap allows more than 3% slippage, which cannot be authorized once.': 'Uma troca permite mais de 3% de slippage, o que não pode ser autorizado de uma vez.',
  'This workflow has too many calls on one network to authorize once.': 'Este fluxo tem chamadas demais em uma rede para ser autorizado de uma vez.',
  'Revoking stops FloFi from starting any further step. Submitted transactions keep being observed. The calls you signed stay valid on chain until they expire (at most one hour); to cancel them on chain at once, revoke them from your wallet in FloFi → Credentials.':
    'Revogar impede a FloFi de iniciar qualquer outra etapa. As transações enviadas continuam sendo observadas. As chamadas que você assinou continuam válidas on-chain até expirarem (no máximo uma hora); para cancelá-las on-chain imediatamente, revogue-as com sua carteira em FloFi → Credenciais.',
  'Switch this wallet to a MetaMask smart account (one time, in MetaMask), then sign again.': 'Converta esta carteira em uma conta inteligente MetaMask (uma vez, no MetaMask) e assine de novo.',
  'Authorized once with your passkey': 'Autorizado uma vez com a sua passkey', 'You confirm each step in your wallet': 'Você confirma cada etapa na sua carteira',
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001
  'Stopped. An earlier step was already sent, and FloFi keeps checking it. Nothing more is submitted.': 'Interrompido. Uma etapa anterior já foi enviada, e a FloFi continua verificando-a. Nada mais é enviado.',
  'Nothing else to sign.': 'Nada mais a assinar.', 'The next step starts once the network confirms it.': 'A próxima etapa começa quando a rede confirmar.',
  'An earlier step did not complete, so this one cannot go on.': 'Uma etapa anterior não foi concluída, por isso esta não pode continuar.',
  'The network is still confirming what the bridge delivered. Try again in a moment.': 'A rede ainda está confirmando o que a ponte entregou. Tente de novo em instantes.',
  'Choose how to authorize this workflow. Each step starts only after the previous one is confirmed on chain.':
    'Escolha como autorizar este fluxo. Cada etapa só começa depois de a anterior ser confirmada na rede.',
  'Confirm each step in my wallet ({0} confirmations at least)': 'Confirmar cada etapa na minha carteira (pelo menos {0} confirmações)',
  'Authorize the whole workflow once': 'Autorizar o fluxo inteiro uma vez', 'Authorizing once is not available here.': 'Autorizar uma vez não está disponível aqui.',
  'Enroll a Credential for every network of this workflow in FloFi → Automations → Credentials first.':
    'Registre primeiro uma Credencial para cada rede deste fluxo em FloFi → Automações → Credenciais.',
  'This FloFi deployment cannot sign delegated steps.': 'Esta instalação do FloFi não pode assinar etapas delegadas.',
  'Not enabled on this FloFi deployment.': 'Não está ativado nesta instalação do FloFi.',
  'Your Credentials for these networks use different passkeys.': 'As suas Credenciais para estas redes usam passkeys diferentes.',
  // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001
  'Delegated execution is not enabled for this network on this FloFi deployment.': 'A execução delegada não está ativada para esta rede nesta implantação da FloFi.',
  'One of these steps has no delegated execution yet.': 'Uma destas etapas ainda não tem execução delegada.',
  'One of these steps cannot be limited on chain for delegated execution.': 'Uma destas etapas não pode ser limitada on-chain para execução delegada.',
  'Health factor after Borrow': 'Fator de saúde após o empréstimo', 'at least {0}': 'pelo menos {0}',
  'This browser cannot use a passkey.': 'Este navegador não consegue usar uma passkey.', 'Authorization limits': 'Limites da autorização',
  'Your passkey signs these limits once. FloFi then executes each step within them, without asking your wallet again, and stops at the first step that would exceed them.':
    'A sua passkey assina estes limites uma vez. O FloFi executa depois cada etapa dentro deles, sem voltar a pedir à sua carteira, e para na primeira etapa que os excederia.',
  'Networks': 'Redes', 'Max {0}': 'Máximo de {0}', 'Max slippage': 'Desvio máximo', 'Valid until': 'Válido até', 'Executions': 'Execuções',
  'This workflow, once': 'Este fluxo, uma vez', 'Sign once with my passkey': 'Assinar uma vez com a minha passkey', 'Back': 'Voltar',
  'Continue to step {0}': 'Continuar para a etapa {0}',
  // Review fix R4: a later step or group may have been sent and failed on chain, so a partial completion never claims nothing later was sent.
  'Partially completed: the reconciled steps stay done and their funds rest in your wallet. The step that stopped shows what happened to it.':
    'Parcialmente concluído: as etapas reconciliadas ficam feitas e os seus fundos ficam na sua carteira. A etapa que parou mostra o que aconteceu com ela.',
  'Revoke workflow authorization': 'Revogar autorização do fluxo',
  'Revocation stops future delegated steps. Submitted transactions keep being observed.': 'A revogação impede etapas delegadas futuras. As transações enviadas continuam sendo observadas.',
  'Try this step again': 'Tentar esta etapa de novo', 'End workflow': 'Encerrar fluxo',
  // Review fix R5: a halted run the server would not resume (its window passed, a step that may have reached the chain, a delegated run).
  'This step cannot be tried again in this workflow: end it, and start a new workflow for anything left to do.':
    'Esta etapa não pode ser tentada de novo neste fluxo: encerre-o e comece um novo fluxo para o que ainda faltar.',
  'This step cannot be tried again in this workflow.': 'Esta etapa não pode ser tentada de novo neste fluxo.',
  'A submitted step has no final outcome yet. FloFi keeps observing it and never resubmits it.':
    'Uma etapa enviada ainda não tem resultado final. O FloFi continua a observá-la e nunca a reenvia.',
  'Every step reconciled.': 'Todas as etapas reconciliadas.', 'Your conversation can show the result.': 'A sua conversa pode mostrar o resultado.',
  'This workflow uses an EVM wallet and a Solana wallet: both must be proven before it starts.':
    'Este fluxo usa uma carteira EVM e uma carteira Solana: as duas precisam ser comprovadas antes de ele começar.',
  'Each step starts only after the previous step is confirmed on chain.': 'Cada etapa só começa depois de a anterior ser confirmada na rede.',
  'A dependent step spends what an earlier step actually delivered (after reconciliation), capped by its own amount.':
    'Uma etapa dependente gasta o que uma etapa anterior realmente entregou (após a reconciliação), limitado ao seu próprio valor.',
  'One authorization is not one transaction: every step still submits its own transactions and pays its own network fees.':
    'Uma autorização não é uma transação: cada etapa continua enviando as suas próprias transações e a pagar as suas próprias taxas de rede.',
};
