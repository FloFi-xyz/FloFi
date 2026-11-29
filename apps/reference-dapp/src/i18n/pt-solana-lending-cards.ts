// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingCards: Readonly<Record<string, string>> = Object.freeze({
  // Card: protocol and market choice.
  'Lending protocol': 'Protocolo de empréstimo',
  'Lending market': 'Mercado de empréstimo',
  'Main Market': 'Main Market',
  'Earn': 'Earn',
  'Earn (not collateral)': 'Earn (não é colateral)',
  'Borrow vault {0}/{1}': 'Cofre de empréstimo {0}/{1}',
  'Funded by step {0}: still spends the {1} it delivers, now on {2}. Press Enter to apply the change.':
    'Financiado pelo passo {0}: continua gastando o {1} que ele entrega, agora em {2}. Pressione Enter para aplicar a mudança.',
  // Card: FULL repay / withdraw (the longer patterns first: the shorter ones would also match them).
  'Repay all · spends at most {0} · {1}': 'Pagar tudo · gasta no máximo {0} · {1}',
  'Withdraw all · expected {0} · {1}': 'Retirar tudo · esperado {0} · {1}',
  'Repay all · {0}': 'Pagar tudo · {0}',
  'Withdraw all · {0}': 'Retirar tudo · {0}',
  'You send at most': 'Envia no máximo',
  'You receive everything (expected)': 'Recebe tudo (esperado)',
  // Card picker: the protocol's markets.
  'Market unavailable now': 'Mercado indisponível agora',
  'Not offered for this action': 'Não oferecido para esta ação',
  'Protocol cap reached': 'Limite do protocolo atingido',
  'Reading the {0} markets…': 'Lendo os mercados da {0}…',
  '{0} markets are not enabled on this deployment.': 'Os mercados da {0} não estão habilitados neste ambiente.',
  'Live {0} market data is unavailable right now. You can still choose a market; Simulate reads it on chain.':
    'Os dados ao vivo dos mercados da {0} estão indisponíveis agora. Você ainda pode escolher um mercado; a simulação o lê on-chain.',
  'Choose a {0} market': 'Escolha um mercado da {0}',
  'Supply APR {0}': 'APR de supply {0}',
  'Borrow APR {0}': 'APR de empréstimo {0}',
  'No market to show.': 'Nenhum mercado para mostrar.',
  // Market facts (protocol-native; never a health factor).
  'Live market data is unavailable right now: nothing is shown as zero. Simulate reads this market on chain.':
    'Os dados ao vivo do mercado estão indisponíveis agora: nada é mostrado como zero. A simulação lê este mercado on-chain.',
  'Supply APR {0} (base rate read on chain, variable).': 'APR de supply {0} (taxa base lida on-chain, variável).',
  'Borrow APR {0} (base rate read on chain, variable).': 'APR de empréstimo {0} (taxa base lida on-chain, variável).',
  'APY {0}, derived from the APR (not a protocol figure, not a promise).': 'APY {0}, derivado do APR (não é um número do protocolo, nem uma promessa).',
  'Rewards APR {0}, shown separately: not included in the rate above.': 'APR de recompensas {0}, mostrado à parte: não está incluído na taxa acima.',
  'Protocol incentives are not included in these figures.': 'Os incentivos do protocolo não estão incluídos nestes números.',
  'Utilization {0}': 'Utilização {0}',
  'Deposit cap remaining {0}': 'Limite de depósito restante {0}',
  'Available liquidity {0}': 'Liquidez disponível {0}',
  'Borrow cap remaining {0}': 'Limite de empréstimo restante {0}',
  'Not collateral: a Jupiter Lend Earn deposit cannot back a loan.': 'Não é colateral: um depósito no Jupiter Lend Earn não pode garantir um empréstimo.',
  'Max LTV {0} · Liquidation threshold {1}': 'LTV máximo {0} · Limite de liquidação {1}',
  'Isolated vault: {0} collateral, {1} debt.': 'Cofre isolado: colateral em {0}, dívida em {1}.',
  'Read at slot {0} · {1}': 'Lido no slot {0} · {1}',
  // Settings: amount, FULL repay / withdraw and the position.
  'Lending settings': 'Configurações de empréstimo',
  'Lending amount': 'Valor da operação',
  'Maximum to repay ({0})': 'Máximo a pagar ({0})',
  'Expected amount ({0})': 'Valor esperado ({0})',
  'Press Enter to apply the change.': 'Pressione Enter para aplicar a mudança.',
  'Repay the whole debt (the amount above is the most this step may spend)': 'Pagar toda a dívida (o valor acima é o máximo que este passo pode gastar)',
  'Withdraw everything (only when the position has no debt; the amount above is what you expect to receive)':
    'Retirar tudo (somente quando a posição não tem dívida; o valor acima é o que você espera receber)',
  'A Jupiter Lend Earn deposit has no position: it is held as Earn shares by the connected wallet.':
    'Um depósito no Jupiter Lend Earn não tem posição: ele fica como cotas Earn na carteira conectada.',
  'Your position in this market (found and bound at Simulate)': 'Sua posição neste mercado (encontrada e vinculada na simulação)',
  'A specific position address': 'Um endereço de posição específico',
  'Position address': 'Endereço da posição',
  'Simulate checks that this position belongs to the connected wallet and to this market.': 'A simulação verifica que esta posição pertence à carteira conectada e a este mercado.',
  'Apply or cancel the card’s change before changing the amount mode or the position.': 'Aplique ou cancele a mudança do card antes de alterar o modo do valor ou a posição.',
  // Settings and card edits: closed Solana lending codes (canvasAmountMessage).
  'Enter a valid Solana position address (a Kamino Lend obligation or a Jupiter Lend vault position).':
    'Digite um endereço de posição Solana válido (uma obligation da Kamino Lend ou uma posição de cofre da Jupiter Lend).',
  'A Jupiter Lend Earn deposit has no position to choose. Use your connected wallet’s Earn deposit.':
    'Um depósito no Jupiter Lend Earn não tem posição para escolher. Use o depósito Earn da sua carteira conectada.',
  'Only Repay and Withdraw can use the whole position. Enter an exact amount.': 'Somente Repay e Withdraw podem usar a posição inteira. Digite um valor exato.',
  'This market is not available for this action. Choose another market.': 'Este mercado não está disponível para esta ação. Escolha outro mercado.',
});
