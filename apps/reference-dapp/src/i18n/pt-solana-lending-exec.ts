// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (exec): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingExec: Readonly<Record<string, string>> = Object.freeze({
  'FloFi Wallet can’t sign Kamino Lend or Jupiter Lend yet. Use Phantom, Solflare or another Solana wallet for this step.':
    'A FloFi Wallet ainda não assina o Kamino Lend nem o Jupiter Lend. Use a Phantom, a Solflare ou outra carteira Solana nesta etapa.',
  'This workflow includes a Kamino Lend or Jupiter Lend step, and FloFi Wallet can’t sign it yet. Use Phantom, Solflare or another Solana wallet for this workflow.':
    'Este fluxo inclui uma etapa do Kamino Lend ou do Jupiter Lend, e a FloFi Wallet ainda não a assina. Use a Phantom, a Solflare ou outra carteira Solana neste fluxo.',
  // Execution panel.
  'Solana lending': 'Empréstimo na Solana',
  'Simulate lending': 'Simular empréstimo',
  'Review lending': 'Revisar empréstimo',
  'Lending review': 'Revisão do empréstimo',
  'MOCKED: a closed-replay test run on a simulated chain. Nothing here is a public Solana execution.':
    'MOCKED: uma execução de teste em replay fechado, numa rede simulada. Nada aqui é uma execução pública na Solana.',
  'The workflow changed. Prior authorization is invalid. Simulate the current lending step again.':
    'O fluxo mudou. A autorização anterior não é mais válida. Simule novamente o passo de empréstimo atual.',
  'Position before and after': 'Posição antes e depois',
  'After': 'Depois',
  'None': 'Nenhum',
  'Protocol limits': 'Limites do protocolo',
  'Accounts this transaction creates': 'Contas que esta transação cria',
  'Network costs': 'Custos de rede',
  'Review validity': 'Validade da revisão',
  'This uses real funds on Solana mainnet. Your wallet will ask you to sign one exact transaction; FloFi never signs for you.':
    'Isto usa fundos reais na Solana mainnet. Sua carteira pedirá que você assine uma transação exata; a FloFi nunca assina por você.',
  'Lending result': 'Resultado do empréstimo',
  'Network fee paid': 'Taxa de rede paga',
  'Sign the reviewed lending transaction in your wallet.': 'Assine na sua carteira a transação de empréstimo revisada.',
  'Execution is unavailable on this network.': 'A execução não está disponível nesta rede.',
  // Review rows (protocol-native; never a health factor).
  'Market': 'Mercado',
  'Repay all, at most': 'Pagar tudo, no máximo',
  'Withdraw all, expected': 'Retirar tudo, esperado',
  'Spends at most': 'Gasta no máximo',
  'Receives at least': 'Recebe no mínimo',
  'New position (created by this transaction)': 'Nova posição (criada por esta transação)',
  'Existing position': 'Posição existente',
  'Kamino Lend obligation': 'Obrigação do Kamino Lend',
  'Jupiter Lend vault position': 'Posição no cofre do Jupiter Lend',
  'Jupiter Lend Earn shares': 'Cotas do Jupiter Lend Earn',
  'Deposits': 'Depósitos',
  'Borrows': 'Empréstimos tomados',
  'LTV': 'LTV',
  'Debt ratio': 'Razão de dívida',
  'Earn shares': 'Cotas Earn',
  'Underlying value': 'Valor subjacente',
  'Max LTV': 'LTV máximo',
  'Liquidation LTV': 'LTV de liquidação',
  'Max LTV (collateral factor)': 'LTV máximo (fator de garantia)',
  'Liquidation threshold': 'Limite de liquidação',
  'Liquidation max limit': 'Limite máximo de liquidação',
  'FloFi keeps debt at or below half of the liquidation limit: {0} {1} · FloFi limit {2} · liquidation {3}':
    'A FloFi mantém a dívida em no máximo metade do limite de liquidação: {0} {1} · limite da FloFi {2} · liquidação {3}',
  'Jupiter Lend Earn holds no debt and backs no loan, so it has no liquidation limit to show.':
    'O Jupiter Lend Earn não tem dívida e não garante empréstimo, então não há limite de liquidação a mostrar.',
  'This operation adds no debt; the protocol re-checks its own limits on chain.': 'Esta operação não adiciona dívida; o protocolo verifica de novo os próprios limites na rede.',
  'Network fee and account rent, at most': 'Taxa de rede e aluguel de contas, no máximo',
  'Maximum network fee and account rent': 'Taxa máxima da rede e aluguel de contas',
  'Ceiling for the fee and any one-time account rent, not an additional charge.': 'Teto para a taxa e qualquer aluguel único de contas, não uma cobrança adicional.',
  'One-time account rent': 'Aluguel único de contas',
  'Token account': 'Conta de token',
  'Temporary wrapped SOL account': 'Conta temporária de SOL embrulhado',
  'Kamino Lend user account': 'Conta de usuário do Kamino Lend',
  'Kamino Lend position (obligation)': 'Posição no Kamino Lend (obrigação)',
  'Kamino Lend rewards account': 'Conta de recompensas do Kamino Lend',
  'Jupiter Lend vault tick account': 'Conta de tick do cofre do Jupiter Lend',
  'Jupiter Lend vault branch account': 'Conta de branch do cofre do Jupiter Lend',
  // Result, verdict and evidence (only what the run's own reconciliation proves).
  'Not reconciled yet': 'Ainda não conciliado',
  'Independently reconciled': 'Conciliado de forma independente',
  'Did not match the Review: kept for review, nothing retried': 'Não correspondeu à revisão: mantido para análise, nada foi repetido',
  'Not determined yet: FloFi keeps checking, nothing is resent': 'Ainda não determinado: a FloFi continua verificando, nada é reenviado',
  'Not executed: nothing moved': 'Não executado: nada foi movimentado',
  'MOCKED closed-replay evidence: a test run on a simulated chain, not a public execution.':
    'Evidência MOCKED de replay fechado: uma execução de teste numa rede simulada, não uma execução pública.',
  'Read-only evidence: no executed transaction is claimed.': 'Evidência somente leitura: nenhuma transação executada é declarada.',
  'Owner-signed on Solana mainnet and independently reconciled from finalized chain data.':
    'Assinado pelo titular na Solana mainnet e conciliado de forma independente a partir de dados finalizados da rede.',
  'Your wallet spent {0}': 'Sua carteira gastou {0}',
  'Your wallet received {0}': 'Sua carteira recebeu {0}',
  'Repaid in full': 'Pago integralmente',
  'Not fully repaid: {0} {1} still owed': 'Não foi pago integralmente: ainda há {0} {1} em dívida',
  'Repayment confirmed; remaining debt not yet confirmed': 'Pagamento confirmado; a dívida restante ainda não foi confirmada',
  'Actually spent': 'Efetivamente gasto',
  'Actually received': 'Efetivamente recebido',
  'Debt is still owed after this repayment. Check the position before preparing another repayment.':
    'Ainda há dívida depois deste pagamento. Verifique a posição antes de preparar outro pagamento.',
  'The position changed after the transaction landed (interest or another operation), so only the transaction and the balances it moved are proven.':
    'A posição mudou depois que a transação entrou na rede (juros ou outra operação), então só a transação e os saldos que ela movimentou estão comprovados.',
  'Market account': 'Conta do mercado',
  'Position account': 'Conta da posição',
  // Simulate presentation.
  'LTV after': 'LTV depois',
  'Debt ratio after': 'Razão de dívida depois',
  'FloFi limit (half of the liquidation limit)': 'Limite da FloFi (metade do limite de liquidação)',
  'One-time account rent, separate from network fees.': 'Aluguel único de contas, separado das taxas de rede.',
  'FloFi keeps debt at or below half of the protocol’s liquidation limit; the protocol re-checks its own limits on chain.':
    'A FloFi mantém a dívida em no máximo metade do limite de liquidação do protocolo; o protocolo verifica de novo os próprios limites na rede.',
  'Repay all spends at most the amount shown. Whether any debt is left is confirmed after the transaction lands.':
    'Pagar tudo gasta no máximo o valor mostrado. Se ainda resta alguma dívida é confirmado depois que a transação entrar na rede.',
  'Rates are variable and read on chain; they can change after this Review.': 'As taxas são variáveis e lidas na rede; podem mudar depois desta revisão.',
  // Simulation refusals (protocol-native).
  'This action would leave more debt than FloFi allows: debt must stay at or below half of the protocol’s liquidation limit. Nothing was sent. Borrow or withdraw less, or repay first.':
    'Esta ação deixaria mais dívida do que a FloFi permite: a dívida deve ficar em no máximo metade do limite de liquidação do protocolo. Nada foi enviado. Tome ou retire menos, ou pague antes.',
  'You have more than one position in this market. Choose the position on the card, then simulate again. Nothing was sent.':
    'Você tem mais de uma posição neste mercado. Escolha a posição no cartão e simule novamente. Nada foi enviado.',
  'No position of the connected wallet was found in this market, so nothing was sent. Supply first, or choose another market.':
    'Nenhuma posição da carteira conectada foi encontrada neste mercado, então nada foi enviado. Faça um depósito antes ou escolha outro mercado.',
  'The connected wallet does not own this position, so nothing was sent. Connect the position’s owner, or choose another position.':
    'A carteira conectada não é dona desta posição, então nada foi enviado. Conecte o titular da posição ou escolha outra posição.',
  'This position belongs to another market, so nothing was sent. Choose the position again on the card.':
    'Esta posição pertence a outro mercado, então nada foi enviado. Escolha a posição novamente no cartão.',
  'This position was liquidated by the protocol, so nothing was sent. Check it in your positions before preparing another operation.':
    'Esta posição foi liquidada pelo protocolo, então nada foi enviado. Verifique-a nas suas posições antes de preparar outra operação.',
  'This Kamino Lend position uses features FloFi does not manage (an elevation group, a referrer or fixed-term reserves). It is shown read-only; nothing was sent.':
    'Esta posição do Kamino Lend usa recursos que a FloFi não gerencia (um grupo de elevação, um referrer ou reservas de prazo fixo). Ela é mostrada somente para leitura; nada foi enviado.',
  'This Kamino Lend position already holds the most reserves the protocol allows, so nothing was sent.':
    'Esta posição do Kamino Lend já tem o máximo de reservas que o protocolo permite, então nada foi enviado.',
  'Your debt is now above the most you authorized for Repay all, so nothing was sent. Raise the maximum to repay, then simulate again.':
    'Sua dívida agora está acima do máximo que você autorizou para Pagar tudo, então nada foi enviado. Aumente o máximo a pagar e simule novamente.',
  'Withdraw all is only possible when the position has no debt. Repay the debt first, or withdraw an exact amount. Nothing was sent.':
    'Retirar tudo só é possível quando a posição não tem dívida. Pague a dívida antes ou retire um valor exato. Nada foi enviado.',
  'This position has no debt to repay in this market, so nothing was sent.': 'Esta posição não tem dívida a pagar neste mercado, então nada foi enviado.',
  'Your current debt is lower than this repayment. Reduce the amount, or choose Repay all, then simulate again.':
    'Sua dívida atual é menor que este pagamento. Reduza o valor ou escolha Pagar tudo, e simule novamente.',
  'This withdrawal is larger than what you supplied in this market. Reduce the amount, then simulate again.':
    'Esta retirada é maior do que o que você depositou neste mercado. Reduza o valor e simule novamente.',
  'You have nothing supplied in this market to withdraw, so nothing was sent.': 'Você não tem nada depositado neste mercado para retirar, então nada foi enviado.',
  'This position has no collateral in this market to borrow against, so nothing was sent. Supply collateral first.':
    'Esta posição não tem garantia neste mercado para tomar empréstimo, então nada foi enviado. Deposite uma garantia antes.',
  'The protocol has paused this market right now, so nothing was sent. Try again later.': 'O protocolo pausou este mercado agora, então nada foi enviado. Tente novamente mais tarde.',
  'The protocol does not allow borrowing from this market right now, so nothing was sent.': 'O protocolo não permite tomar empréstimo neste mercado agora, então nada foi enviado.',
  'This amount is above the market’s remaining protocol cap, so nothing was sent. Try a smaller amount.':
    'Este valor está acima do limite restante do protocolo para este mercado, então nada foi enviado. Tente um valor menor.',
  'The market does not have enough available liquidity for this amount right now, so nothing was sent. Try a smaller amount.':
    'O mercado não tem liquidez disponível suficiente para este valor agora, então nada foi enviado. Tente um valor menor.',
  'The protocol’s price oracle could not be read, so FloFi cannot check this position’s risk. Nothing was sent; try again shortly.':
    'O oráculo de preço do protocolo não pôde ser lido, então a FloFi não consegue verificar o risco desta posição. Nada foi enviado; tente novamente em instantes.',
  'Your wallet holds a wrapped SOL account. Unwrap it in your wallet, then simulate again.':
    'Sua carteira tem uma conta de SOL embrulhado. Desembrulhe-a na sua carteira e simule novamente.',
  'This operation does not fit in one Solana transaction for this position, so nothing was sent.':
    'Esta operação não cabe em uma transação Solana para esta posição, então nada foi enviado.',
  'The Jupiter Lend API did not answer, so this vault operation could not be prepared. Nothing was sent; try again shortly.':
    'A API do Jupiter Lend não respondeu, então esta operação no cofre não pôde ser preparada. Nada foi enviado; tente novamente em instantes.',
  'The Jupiter Lend API answered with accounts or amounts FloFi could not verify, so nothing was sent. Try again later.':
    'A API do Jupiter Lend respondeu com contas ou valores que a FloFi não conseguiu verificar, então nada foi enviado. Tente novamente mais tarde.',
  // Closed codes after the core fix (Simulate, the wallet request, submission checks and observation).
  'The most you authorized for Repay all does not cover your debt plus the interest that can accrue before the transaction lands, so nothing was sent. Raise the maximum to repay, then simulate again.':
    'O máximo que você autorizou para Pagar tudo não cobre a sua dívida mais os juros que podem acumular antes de a transação entrar na rede, então nada foi enviado. Aumente o máximo a pagar e simule novamente.',
  'The most you authorized for Repay all does not cover your debt plus the interest that can accrue before the transaction lands, so nothing was sent. Raise the maximum to repay to at least {0}, then simulate again.':
    'O máximo que você autorizou para Pagar tudo não cobre a sua dívida mais os juros que podem acumular antes de a transação entrar na rede, então nada foi enviado. Aumente o máximo a pagar para pelo menos {0} e simule novamente.',
  'This amount is too small for the protocol to process (it rounds to nothing at the protocol’s exchange rate), so nothing was sent. Enter a larger amount, then simulate again.':
    'Este valor é pequeno demais para o protocolo processar (ele arredonda para nada na taxa de câmbio do protocolo), então nada foi enviado. Informe um valor maior e simule novamente.',
  'FloFi could not list your positions in this market right now, so it did not choose one for you. Choose the position explicitly from your positions, or try again shortly. Nothing was sent.':
    'A FloFi não conseguiu listar as suas posições neste mercado agora, então não escolheu uma por você. Escolha a posição explicitamente nas suas posições ou tente novamente em instantes. Nada foi enviado.',
  'This reserve charges a borrow fee that FloFi does not include in its Review, so borrowing here is not offered. Nothing was sent.':
    'Esta reserva cobra uma taxa de empréstimo que a FloFi não inclui na revisão, então tomar emprestado aqui não é oferecido. Nada foi enviado.',
  'FloFi could not reach the Solana network right now. Nothing new was sent; a transaction already submitted keeps being checked and is never resent. Try again shortly.':
    'A FloFi não conseguiu acessar a rede Solana agora. Nada novo foi enviado; uma transação já enviada continua sendo verificada e nunca é reenviada. Tente novamente em instantes.',
  'Still confirming: the network cannot yet prove whether this transaction can still land. Observe again shortly; nothing is resent.':
    'Ainda confirmando: a rede ainda não consegue comprovar se esta transação ainda pode entrar. Observe novamente em instantes; nada é reenviado.',
  'Still confirming: the network has not yet returned the transaction details FloFi needs to verify it. Observe again shortly; nothing is resent.':
    'Ainda confirmando: a rede ainda não devolveu os detalhes da transação de que a FloFi precisa para verificá-la. Observe novamente em instantes; nada é reenviado.',
  'submission result unknown': 'resultado do envio desconhecido',
  // Card facts: why a Borrow card does not offer a market (closed market notes read on chain).
  'Borrowing is not offered in this market: the reserve charges a borrow fee that FloFi does not include in its Review.':
    'Tomar emprestado não é oferecido neste mercado: a reserva cobra uma taxa de empréstimo que a FloFi não inclui na revisão.',
  'Borrowing is not offered in this market right now: its utilization is at the protocol’s borrowing limit.':
    'Tomar emprestado não é oferecido neste mercado agora: a utilização dele está no limite de empréstimo do protocolo.',
  // Whole-workflow Review lines (one key per protocol; the Aave lines are unchanged).
  'Supply {0} to Kamino Lend · {1}': 'Depositar {0} no Kamino Lend · {1}',
  'Supply to Kamino Lend · {0}': 'Depositar no Kamino Lend · {0}',
  'Repay {0} to Kamino Lend · {1}': 'Pagar {0} ao Kamino Lend · {1}',
  'Repay to Kamino Lend · {0}': 'Pagar ao Kamino Lend · {0}',
  'Borrow {0} from Kamino Lend · {1}': 'Tomar {0} emprestado do Kamino Lend · {1}',
  'Borrow from Kamino Lend · {0}': 'Tomar emprestado do Kamino Lend · {0}',
  'Withdraw {0} from Kamino Lend · {1}': 'Retirar {0} do Kamino Lend · {1}',
  'Withdraw from Kamino Lend · {0}': 'Retirar do Kamino Lend · {0}',
  'Supply {0} to Jupiter Lend · {1}': 'Depositar {0} no Jupiter Lend · {1}',
  'Supply to Jupiter Lend · {0}': 'Depositar no Jupiter Lend · {0}',
  'Repay {0} to Jupiter Lend · {1}': 'Pagar {0} ao Jupiter Lend · {1}',
  'Repay to Jupiter Lend · {0}': 'Pagar ao Jupiter Lend · {0}',
  'Borrow {0} from Jupiter Lend · {1}': 'Tomar {0} emprestado do Jupiter Lend · {1}',
  'Borrow from Jupiter Lend · {0}': 'Tomar emprestado do Jupiter Lend · {0}',
  'Withdraw {0} from Jupiter Lend · {1}': 'Retirar {0} do Jupiter Lend · {1}',
  'Withdraw from Jupiter Lend · {0}': 'Retirar do Jupiter Lend · {0}',
  // Attempt states (`SOLANA_LENDING_ATTEMPT_STATES`; {0} is the operation): the transaction's state, never a raw code.
  '{0}: prepared': '{0}: transação preparada',
  '{0}: cancelled': '{0}: transação cancelada',
  '{0}: submitting': '{0}: enviando a transação',
  '{0}: submission result unknown': '{0}: resultado do envio desconhecido',
  '{0}: pending': '{0}: transação pendente',
  '{0}: confirmed': '{0}: transação confirmada',
  '{0}: reverted': '{0}: transação revertida',
  '{0}: expired': '{0}: transação expirada',
  '{0}: not found': '{0}: transação não encontrada',
  '{0}: reconciliation required': '{0}: conciliação necessária',
  '{0}: not submitted': '{0}: transação não enviada',
  // Dashboard run titles.
  'Kamino Lend workflow': 'Fluxo do Kamino Lend',
  'Jupiter Lend workflow': 'Fluxo do Jupiter Lend',
});
