// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-TRANSFER-UX-001: the shared chat-to-wallet execution experience, its readable errors and Solana transfers. */
export const portugueseExecutionUx: Readonly<Record<string, string>> = {
  'The bridge provider could not be verified. Nothing was sent. Try again later.': 'Não foi possível verificar o fornecedor da ponte. Nada foi enviado. Tente novamente mais tarde.',
  'The bridge provider did not respond in time. Try again in a moment.': 'O fornecedor da ponte não respondeu a tempo. Volte a tentar dentro de momentos.',
  'The bridge provider returned an invalid response. Try again later.': 'O fornecedor da ponte devolveu uma resposta inválida. Tente novamente mais tarde.',
  'The network rejected the bridge transaction during simulation. Nothing was sent.': 'A rede rejeitou a transação da ponte durante a simulação. Nada foi enviado.',
  'Your source wallet needs more native currency for the network fee.': 'A carteira de origem precisa de mais moeda nativa para pagar a taxa da rede.',
  'Your source wallet does not hold enough of the asset to bridge this amount.': 'A carteira de origem não tem saldo suficiente do ativo para transferir este montante.',
  'Across cannot execute this bridge through the Universal Router.': 'A Across não pode executar esta ponte através do Universal Router.',
  'FloFi could not complete the bridge request. Try again later.': 'A FloFi não conseguiu concluir o pedido de ponte. Tente novamente mais tarde.',
  'Could not switch your wallet to the workflow network. Check your wallet and try again.': 'Não foi possível mudar a carteira para a rede do fluxo. Verifique a carteira e tente novamente.',
  'Maximum token account deposit': 'Depósito máximo da conta de token',
  'Only paid if the recipient token account must be recreated before this transfer lands.': 'Só é pago se for necessário recriar a conta de token do destinatário antes da confirmação da transferência.',
  'Reviewed sender': 'Remetente revisto', 'Mainnet · Real funds': 'Mainnet · Fundos reais', 'Public testnet · Test funds': 'Testnet pública · Fundos de teste',
  'Token mint': 'Mint do token', 'Token contract': 'Contrato do token', 'Token decimals': 'Casas decimais do token', 'Token program': 'Programa do token',
  'Other SPL token': 'Outro token SPL',
  'FloFi verifies the mint, decimals, token program and supported extensions on chain before signing.': 'A FloFi verifica o mint, as casas decimais, o programa e as extensões suportadas na blockchain antes da assinatura.',
  'Transaction and reconciliation evidence': 'Evidências da transação e da reconciliação', 'View receipt and evidence': 'Ver recibo e evidências',
  'Send {0} to {1} on {2}.': 'Enviar {0} para {1} na {2}.', 'Solana transfer': 'Transferência Solana', 'Solana Devnet transfer': 'Transferência Solana Devnet',
  'Token approvals': 'Autorizações de tokens', 'Recipient token account deposit': 'Depósito da conta de token do destinatário',
  'Opens the recipient\'s token account; paid once, separate from the network fee.': 'Abre a conta de token do destinatário; pago uma vez, separado da taxa de rede.',
  'This token is not on FloFi\'s verified list. Its mint, decimals and token program were checked on chain; confirm it is the token you intend to send.':
    'Este token não está na lista verificada da FloFi. O mint, as casas decimais e o programa foram verificados na blockchain; confirme que é o token que pretende enviar.',
  'Token-2022 token: only extensions FloFi can verify were found, and the recipient receives exactly the amount sent.':
    'Token Token-2022: só foram encontradas extensões que a FloFi consegue verificar e o destinatário recebe exatamente o valor enviado.',
  'Preparing authorization…': 'Preparando a autorização…',
  'Solana address': 'Endereço Solana', 'Transfer details': 'Detalhes da transferência', 'From': 'De', 'Transfer result': 'Resultado da transferência',
  'Transfer independently reconciled. Sent {0}; the recipient received {1}; fee {2}.':
    'Transferência reconciliada de forma independente. Enviado {0}; o destinatário recebeu {1}; taxa {2}.',
  // Readable simulation errors.
  'Connect the wallet that will sign this workflow, then simulate again.': 'Conecte a carteira que vai assinar este fluxo e simule novamente.',
  'This address is a contract, not a wallet. FloFi sends ETH only to wallets on this network. Use another address.': 'Este endereço é um contrato, não uma carteira. A FloFi só envia ETH para carteiras nesta rede. Use outro endereço.',
  'The payment of ETH in step {0} goes to a contract, not a wallet, so this workflow cannot run in one confirmation. Nothing was sent. Use another address for it.': 'O pagamento de ETH da etapa {0} vai para um contrato, não para uma carteira, então este fluxo não pode ser feito em uma única confirmação. Nada foi enviado. Use outro endereço para ele.',
  'The payment of ETH in step {0} goes to a smart account (EIP-7702) whose code FloFi has not reviewed, so this workflow cannot run in one confirmation. Nothing was sent. Use another address for it.': 'O pagamento de ETH da etapa {0} vai para uma smart account (EIP-7702) cujo código a FloFi não revisou, então este fluxo não pode ser feito em uma única confirmação. Nada foi enviado. Use outro endereço para ele.',
  'A payment of ETH in this workflow goes to a contract, not a wallet, so it cannot run in one confirmation. Nothing was sent. Use another address for it.': 'Um pagamento de ETH deste fluxo vai para um contrato, não para uma carteira, então ele não pode ser feito em uma única confirmação. Nada foi enviado. Use outro endereço para ele.',
  'A payment of ETH in this workflow goes to a smart account (EIP-7702) whose code FloFi has not reviewed, so it cannot run in one confirmation. Nothing was sent. Use another address for it.': 'Um pagamento de ETH deste fluxo vai para uma smart account (EIP-7702) cujo código a FloFi não revisou, então ele não pode ser feito em uma única confirmação. Nada foi enviado. Use outro endereço para ele.',
  'The transaction is on the network. The destination address changed its code before it arrived, so FloFi cannot confirm the result by itself. Do not send it again: check the address on the explorer first.': 'A transação está na rede. O endereço de destino mudou o código antes de ela chegar, então a FloFi não consegue confirmar o resultado sozinha. Não envie de novo: confira antes o endereço no explorador.',
  'This address is a smart account (EIP-7702) whose code FloFi has not reviewed, so ETH is not sent to it. Use another address.': 'Este endereço é uma smart account (EIP-7702) cujo código a FloFi não revisou, então o ETH não é enviado para ele. Use outro endereço.',
  'The destination address changed after this review. Nothing was sent. Simulate again.': 'O endereço de destino mudou depois desta revisão. Nada foi enviado. Simule de novo.',
  'Check the destination address. It must be a valid wallet address on this network, not a token or program account.':
    'Verifique o endereço de destino. Tem de ser um endereço de carteira válido nesta rede, não uma conta de token nem de programa.',
  'This token uses a token feature FloFi cannot verify safely. Nothing was simulated or sent.':
    'Este token usa uma funcionalidade que a FloFi não consegue verificar com segurança. Nada foi simulado nem enviado.',
  'The token details do not match what is on the network. Check the token on the Canvas and simulate again.':
    'Os dados do token não correspondem aos da rede. Verifique o token no Canvas e simule novamente.',
  'Check the amount. It is outside what this network or token accepts.': 'Verifique o valor. Está fora do que esta rede ou este token aceita.',
  'Your current debt is lower than this repayment. Reduce the amount and simulate again.': 'A sua dívida atual é inferior a este reembolso. Reduza o valor e simule novamente.',
  'This account is upgraded to a smart account (EIP-7702) whose code FloFi has not verified, and that code could act on funds this workflow sends to it. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.':
    'Esta conta foi atualizada para uma conta inteligente (EIP-7702) cujo código a FloFi não verificou, e esse código pode agir sobre os fundos que este fluxo lhe envia. Use uma conta normal ou uma MetaMask Smart Account. Nada foi simulado nem enviado.',
  'This address is a smart contract wallet (for example a Safe), so it cannot sign this transaction itself. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.':
    'Este endereço é uma carteira de contrato inteligente (por exemplo, uma Safe), por isso não pode assinar esta transação. Use uma conta normal ou uma MetaMask Smart Account. Nada foi simulado nem enviado.',
  'Execution is paused on this FloFi server right now, so nothing was signed or sent. Try again later.': 'A execução está pausada neste servidor FloFi no momento, por isso nada foi assinado nem enviado. Tente novamente mais tarde.',
  'This action is not available on this FloFi server right now. Nothing was simulated or sent.':
    'Esta ação não está disponível neste servidor FloFi neste momento. Nada foi simulado nem enviado.',
  'The network rejected this transaction in simulation, so nothing was sent. Check the amounts and your balances, then simulate again.':
    'A rede rejeitou esta transação na simulação, por isso nada foi enviado. Verifique os montantes e os seus saldos e simule novamente.',
  'FloFi could not complete this simulation, and nothing was sent. Check the workflow on the Canvas, then simulate again.':
    'A FloFi não conseguiu concluir esta simulação e nada foi enviado. Verifique o fluxo no Canvas e simule novamente.',
  'Check the workflow': 'Verifique o fluxo',
  // The one owner action after a simulation.
  'Authorize in wallet': 'Autorizar na carteira',
  // The /approve signing surface and its compact proposal notice.
  'This proposal was loaded for {0}. Switch your wallet to that account to authorize it.': 'Esta proposta foi carregada para {0}. Mude a carteira para essa conta para a autorizar.',
  'Doesn’t count as collateral': 'Não serve de garantia',
  'This deposit doesn’t count as collateral, so you can’t borrow against it.': 'Este depósito não serve de garantia, então não dá para tomar empréstimo com ele.',
  'To use this USDC on Avalanche, the receiving wallet needs AVAX for network fees. FloFi can’t bridge AVAX yet.': 'Para usar este USDC na Avalanche, a carteira que recebe precisa de AVAX para as taxas de rede. A FloFi ainda não faz bridge de AVAX.',
  'FloFi Wallet doesn’t work on Avalanche yet. Use another wallet for this workflow.': 'A FloFi Wallet ainda não funciona na Avalanche. Use outra carteira neste fluxo.',
  'FloFi Wallet can’t sign this Solana bridge yet. Use Phantom, Solflare or another Solana wallet for this bridge.': 'A FloFi Wallet ainda não assina esta bridge da Solana. Use a Phantom, a Solflare ou outra carteira Solana nesta bridge.',
  'This workflow includes a Solana bridge that FloFi Wallet can’t sign yet. Use Phantom, Solflare or another Solana wallet for this workflow.': 'Este fluxo inclui uma bridge da Solana que a FloFi Wallet ainda não assina. Use a Phantom, a Solflare ou outra carteira Solana neste fluxo.',
  'FloFi prepares a fresh simulation for this wallet. Check it, then authorize in your wallet.': 'A FloFi prepara uma simulação nova para esta carteira. Verifique-a e autorize na sua carteira.',
  'This proposal is already in a FloFi workflow for your wallet. Restore it to continue. An interrupted run stays in Your runs: reconcile it before starting again.':
    'Esta proposta já está num fluxo FloFi da sua carteira. Restaure-a para continuar. Uma execução interrompida fica em As suas execuções: reconcilie-a antes de recomeçar.',
  'Connect your wallet to load this proposal for a fresh simulation and your signature.': 'Conecte a carteira para carregar esta proposta para uma simulação nova e a sua assinatura.',
  'Authorize with your wallet': 'Autorizar com a sua carteira', 'Transaction to authorize': 'Transação a autorizar', '{0} actions': '{0} ações',
  'Requested actions': 'Ações pedidas', 'Valid for': 'Válido durante', '{0}s': '{0} s', 'Transactions': 'Transações',
  'You can return to your conversation. Its status follows this result when status sharing is on.':
    'Pode voltar à sua conversa. O estado segue este resultado quando a partilha de estado está ativa.',
  'View in FloFi': 'Ver na FloFi', 'Ready to authorize': 'Pronto para autorizar',
  'Check the details, then authorize. Your wallet shows the exact transaction for your confirmation.': 'Verifique os detalhes e autorize. A sua carteira mostra a transação exata para confirmar.',
  'Connect the wallet that will sign. Nothing is authorized until you confirm in your wallet.': 'Conecte a carteira que vai assinar. Nada é autorizado até confirmar na sua carteira.',
};
