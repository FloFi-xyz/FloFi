// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingCards: Readonly<Record<string, string>> = Object.freeze({
  // Card: protocol and market choice.
  'Lending protocol': 'Protocolo de empréstimo',
  'Lending market': 'Mercado de empréstimo',
  'Main Market': 'Main Market',
  'Earn': 'Earn',
  'Earn (not collateral)': 'Earn (não é garantia)',
  'Borrow vault {0}/{1}': 'Cofre de empréstimo {0}/{1}',
  'Funded by step {0}: still spends the {1} it delivers, now on {2}. Press Enter to apply the change.':
    'Financiada pela etapa {0}: continua gastando o {1} que ela entrega, agora na {2}. Pressione Enter para aplicar a mudança.',
  // Card: FULL repay / withdraw (the longer patterns first: the shorter ones would also match them).
  'Repay all · spends at most {0} · {1}': 'Pagar tudo · gasta no máximo {0} · {1}',
  'Withdraw all · expected {0} · {1}': 'Retirar tudo · esperado {0} · {1}',
  'Repay all · {0}': 'Pagar tudo · {0}',
  'Withdraw all · {0}': 'Retirar tudo · {0}',
  'You send at most': 'Você envia no máximo',
  'You receive everything (expected)': 'Você recebe tudo (esperado)',
  // Card picker: the protocol's markets.
  'Market unavailable now': 'Mercado indisponível agora',
  'Not offered for this action': 'Não oferecido para esta ação',
  'Protocol cap reached': 'Limite do protocolo atingido',
  'Reading the {0} markets…': 'Lendo os mercados do {0}…',
  '{0} markets are not enabled on this deployment.': 'Os mercados do {0} não estão habilitados neste ambiente.',
  'Live {0} market data is unavailable right now. You can still choose a market; Simulate reads it on chain.':
    'Os dados ao vivo dos mercados do {0} estão indisponíveis agora. Você ainda pode escolher um mercado; a simulação o lê na rede.',
  'Choose a {0} market': 'Escolha um mercado do {0}',
  'No market to show.': 'Nenhum mercado para mostrar.',
  // Market facts (protocol-native; never a health factor).
  'Live market data is unavailable right now: nothing is shown as zero. Simulate reads this market on chain.':
    'Os dados ao vivo do mercado estão indisponíveis agora: nada é mostrado como zero. A simulação lê este mercado na rede.',
  // After the longer patterns: as a template, the short form would also match them.
  'Supply APR {0}': 'APR de depósito {0}',
  'Borrow APR {0}': 'APR de empréstimo {0}',
  'Protocol incentives are not included in these figures.': 'Os incentivos do protocolo não estão incluídos nestes números.',
  'Not collateral: a Jupiter Lend Earn deposit cannot back a loan.': 'Não é garantia: um depósito no Jupiter Lend Earn não pode garantir um empréstimo.',
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS02 §8/§9): the compact market facts (short labels, qualifications as hints) and their freshness.
  'Supply APR': 'APR de depósito',
  'Borrow APR': 'APR de empréstimo',
  'Est. APY': 'APY estimado',
  'Rewards APR': 'APR de recompensas',
  'Utilization': 'Utilização',
  'Remaining deposit cap': 'Limite de depósito restante',
  'Available liquidity': 'Liquidez disponível',
  'Remaining borrow cap': 'Limite de empréstimo restante',
  'No (Earn deposit)': 'Não (depósito Earn)',
  'Isolated vault': 'Cofre isolado',
  '{0} collateral · {1} debt': 'garantia {0} · dívida {1}',
  'Base rate read on chain, variable.': 'Taxa base lida na rede, variável.',
  'Base rate read on chain, variable. Protocol incentives are not included.': 'Taxa base lida na rede, variável. Os incentivos do protocolo não estão incluídos.',
  'Derived from the APR: not a protocol figure, not a promise.': 'Derivado do APR: não é um número do protocolo, nem uma promessa.',
  'Shown separately: not included in the rate above.': 'Mostrado à parte: não está incluído na taxa acima.',
  'A Jupiter Lend Earn deposit cannot back a loan.': 'Um depósito no Jupiter Lend Earn não pode garantir um empréstimo.',
  'Updated at {0} UTC': 'Atualizado às {0} UTC',
  'Refresh values': 'Atualizar valores',
  'Outdated values': 'Valores desatualizados',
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
  'Apply or cancel the card’s change before changing the amount mode or the position.': 'Aplique ou cancele a mudança do cartão antes de alterar o modo do valor ou a posição.',
  // Settings and card edits: closed Solana lending codes (canvasAmountMessage).
  'Enter a valid Solana position address (a Kamino Lend obligation or a Jupiter Lend vault position).':
    'Digite um endereço de posição Solana válido (uma obrigação do Kamino Lend ou uma posição de cofre do Jupiter Lend).',
  'A Jupiter Lend Earn deposit has no position to choose. Use your connected wallet’s Earn deposit.':
    'Um depósito no Jupiter Lend Earn não tem posição para escolher. Use o depósito Earn da sua carteira conectada.',
  'Only Repay and Withdraw can use the whole position. Enter an exact amount.': 'Só um pagamento ou uma retirada pode usar a posição inteira. Digite um valor exato.',
  'This market is not available for this action. Choose another market.': 'Este mercado não está disponível para esta ação. Escolha outro mercado.',
});
