// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (dashboard): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingDashboard: Readonly<Record<string, string>> = Object.freeze({
  // Position scan coverage.
  'Kamino Lend covers the wallet’s obligations on the Kamino Main Market, including ones opened outside FloFi. Obligations in an elevation group, Multiply or leverage obligations and other markets are shown read-only or reported, never managed.':
    'A Kamino Lend cobre as obligations da carteira no Kamino Main Market, inclusive as abertas fora da FloFi. Obligations em um grupo de elevação, obligations de Multiply ou alavancagem e outros mercados são mostradas somente para leitura ou informadas, nunca gerenciadas.',
  'Jupiter Lend covers Earn deposits (jlTokens) for SOL, USDC and USDT and Borrow vault positions in the SOL/USDC and SOL/USDT vaults held by the wallet. Other vaults are outside this scan.':
    'A Jupiter Lend cobre depósitos Earn (jlTokens) de SOL, USDC e USDT e posições dos cofres Borrow SOL/USDC e SOL/USDT mantidas pela carteira. Outros cofres ficam fora desta verificação.',
  // Scan notices.
  'Only the standard Kamino Lend obligations (ids 0–3) could be checked: this RPC does not list obligations, so Multiply, leverage or other obligations may be missing.':
    'Só foi possível verificar as obligations padrão da Kamino Lend (ids 0–3): este RPC não lista obligations, então obligations de Multiply, alavancagem ou outras podem estar faltando.',
  'A Kamino Lend obligation closed while it was being read. Refresh to see the current positions.':
    'Uma obligation da Kamino Lend foi fechada durante a leitura. Atualize para ver as posições atuais.',
  'A Kamino Lend obligation changed while it was being read. Refresh to see it.': 'Uma obligation da Kamino Lend mudou durante a leitura. Atualize para vê-la.',
  'A Kamino Lend obligation uses a reserve that could not be read, so it is not shown.': 'Uma obligation da Kamino Lend usa uma reserva que não pôde ser lida, por isso não é mostrada.',
  'A Kamino Lend obligation uses a reserve outside the Main Market, so it is not shown.': 'Uma obligation da Kamino Lend usa uma reserva fora do Main Market, por isso não é mostrada.',
  'A Kamino Lend obligation uses an elevation group FloFi does not know, so it is not shown.':
    'Uma obligation da Kamino Lend usa um grupo de elevação que a FloFi não conhece, por isso não é mostrada.',
  'Current rates could not be read; they are shown as unavailable.': 'As taxas atuais não puderam ser lidas; elas aparecem como indisponíveis.',
  'A position could not be read in a form FloFi knows, so it is not shown.': 'Uma posição não pôde ser lida em um formato que a FloFi conhece, por isso não é mostrada.',
  'A position ({0}) could not be shown (reference {1}).': 'Uma posição ({0}) não pôde ser mostrada (referência {1}).',
  'Jupiter Lend Borrow vault positions could not be discovered (reference {0}). Earn deposits are shown when they could be read.':
    'As posições dos cofres Borrow da Jupiter Lend não puderam ser descobertas (referência {0}). Os depósitos Earn aparecem quando puderam ser lidos.',
  'Positions could not be read (reference {0}).': 'As posições não puderam ser lidas (referência {0}).',
  // Rows.
  'Supplied as collateral': 'Fornecido como garantia',
  'Supplied (Earn)': 'Fornecido (Earn)',
  'Borrowed (variable rate)': 'Emprestado (taxa variável)',
  'No supplied or borrowed amounts in this position.': 'Nenhum valor fornecido ou emprestado nesta posição.',
  // Facts.
  'Supply rate (APR) · {0}': 'Taxa de depósito (APR) · {0}',
  'Rewards (APR, separate from the rate) · {0}': 'Recompensas (APR, separadas da taxa) · {0}',
  'Borrow rate (APR) · {0}': 'Taxa de empréstimo (APR) · {0}',
  'Collateral value': 'Valor da garantia',
  'Not collateral (an Earn deposit never backs a loan)': 'Não é garantia (um depósito Earn nunca garante um empréstimo)',
  'Outstanding debt': 'Dívida em aberto',
  'Accrued interest': 'Juros acumulados',
  'Included in the debt shown (not reported separately)': 'Incluídos na dívida mostrada (não informados separadamente)',
  'Borrowing capacity (protocol limit)': 'Capacidade de empréstimo (limite do protocolo)',
  'Loan-to-value (LTV)': 'Relação empréstimo/valor (LTV)',
  'Max LTV (borrow limit)': 'LTV máximo (limite de empréstimo)',
  'Risk metric': 'Métrica de risco',
  'None: an Earn deposit is not collateral and has no debt': 'Nenhuma: um depósito Earn não é garantia e não tem dívida',
  'Available to withdraw · {0}': 'Disponível para sacar · {0}',
  'Checked at Simulate (it depends on your debt)': 'Verificado na simulação (depende da sua dívida)',
  'Position read': 'Posição lida',
  'At slot {0}': 'No slot {0}',
  'Rates read': 'Taxas lidas',
  '{0} (slot {1})': '{0} (slot {1})',
  '{0} ({1} oracle)': '{0} (oráculo da {1})',
  '(vault oracle price)': '(preço do oráculo do cofre)',
  'Risk uses the protocol’s own measures and oracle prices at the read slot, not an Aave health factor. FloFi’s Review refuses a borrow or withdrawal that would leave debt above half of the protocol’s liquidation limit.':
    'O risco usa as medidas e os preços de oráculo do próprio protocolo no slot lido, não um fator de saúde da Aave. A revisão da FloFi recusa um empréstimo ou saque que deixaria a dívida acima da metade do limite de liquidação do protocolo.',
  // Identifiers.
  'Obligation': 'Obligation',
  'Vault': 'Cofre',
  'Position': 'Posição',
  'Position NFT mint': 'Mint do NFT da posição',
  'Share token (jlToken)': 'Token de cotas (jlToken)',
  'Share account': 'Conta de cotas',
  'Shares': 'Cotas',
  'Elevation group': 'Grupo de elevação',
  // Read-only reasons.
  'Read-only: this obligation uses an elevation group (for example Multiply or a correlated-asset mode), which FloFi does not manage.':
    'Somente leitura: esta obligation usa um grupo de elevação (por exemplo Multiply ou um modo de ativos correlacionados), que a FloFi não gerencia.',
  'Read-only: this is not a standard Kamino Lend obligation (for example Multiply or leverage), which FloFi does not manage.':
    'Somente leitura: esta não é uma obligation padrão da Kamino Lend (por exemplo Multiply ou alavancagem), que a FloFi não gerencia.',
  'Read-only: this obligation uses reserves outside FloFi’s registered SOL, USDC and USDT markets.':
    'Somente leitura: esta obligation usa reservas fora dos mercados SOL, USDC e USDT registrados na FloFi.',
  'Read-only: this market is outside FloFi’s registered markets.': 'Somente leitura: este mercado está fora dos mercados registrados na FloFi.',
  'Read-only: this position’s address could not be identified.': 'Somente leitura: o endereço desta posição não pôde ser identificado.',
  'Read-only: FloFi cannot prepare actions for this position.': 'Somente leitura: a FloFi não pode preparar ações para esta posição.',
  // Actions.
  'Add supply': 'Adicionar depósito',
  'Repay all': 'Reembolsar tudo',
  'Withdraw all': 'Sacar tudo',
  'Owed now': 'Devido agora',
  'Held now': 'Mantido agora',
  'Amount ({0})': 'Valor ({0})',
  'Repays the whole debt. Spends at most {0} {1}, the maximum you authorize; the protocol takes only what is owed when it lands.':
    'Reembolsa a dívida inteira. Gasta no máximo {0} {1}, o máximo que você autoriza; o protocolo leva apenas o que é devido quando a transação é confirmada.',
  'Withdraws everything this position holds: about {0} {1} expected.': 'Saca tudo o que esta posição mantém: cerca de {0} {1} esperados.',
  'Prepare in the Editor': 'Preparar no Editor',
});
