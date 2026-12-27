// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): Portuguese of the Portfolio page's snapshot (`appv2/portfolio-overview.tsx`) and of the sentences a snapshot says anywhere
 * (`domain/portfolio-snapshot-text.ts`), which an MCP host receives in both languages. New keys only: V2's catalog holds them, and no other page translates with it.
 */
export const portuguesePortfolioPage: Readonly<Record<string, string>> = Object.freeze({
  // The figures and their state
  'Net worth': 'Patrimônio líquido', 'Assets found': 'Ativos encontrados', 'In wallets': 'Em carteiras',
  'Complete': 'Completo', 'Partial': 'Parcial', 'Reading…': 'Lendo…', '{0} · partial': '{0} · parcial',
  'Connected wallets only. Positions and your other wallets are still being read.': 'Só as carteiras conectadas. As posições e as suas outras carteiras ainda estão sendo lidas.',
  'The whole portfolio could not be read now. These are the balances of the connected wallets.': 'Não foi possível ler o portfólio inteiro agora. Estes são os saldos das carteiras conectadas.',
  'Some balances have no verified price and are not in this figure.': 'Alguns saldos estão sem preço verificado e não entram neste valor.',
  'Refresh failed. Try again.': 'Não foi possível atualizar. Tente de novo.',
  'Not known': 'Não se sabe',
  // What can be used (BUILD-FLOFI-UFA-002)
  'Available': 'Disponível', 'Available: {0}': 'Disponível: {0}', 'Reserved': 'Reservado', 'Network fees': 'Taxas de rede', 'Frozen': 'Congelado', 'Protected': 'Protegido', 'Outside FloFi': 'Fora da FloFi', 'Not confirmed': 'Não confirmado',
  'Open operations not checked.': 'Operações em andamento não conferidas.',
  'Verify or link this wallet: {0}.': 'Verifique ou vincule esta carteira: {0}.',
  'An operation is still being confirmed.': 'Há uma operação sendo confirmada.',
  'Not confirmed: {0}.': 'Não confirmado: {0}.',
  'Spendable bitcoin not read.': 'Bitcoin disponível não lido.',
  // Allocation
  'Allocation': 'Distribuição', 'By network': 'Por rede', 'By asset': 'Por ativo', 'By protocol': 'Por protocolo', 'Others': 'Outros',
  // Wallets
  '1 more wallet of your account is not in these figures.': 'Mais 1 carteira da sua conta não está nestes valores.',
  '{0} more wallets of your account are not in these figures.': 'Mais {0} carteiras da sua conta não estão nestes valores.',
  'Your Bitcoin wallet is not in these figures: it could not be checked now.': 'A sua carteira Bitcoin não está nestes valores: não foi possível verificá-la agora.',
  'FloFi could not check now whether your account has a Bitcoin wallet. If it does, it is not in these figures.': 'A FloFi não conseguiu verificar agora se a sua conta tem uma carteira Bitcoin. Se tiver, ela não está nestes valores.',
  'Another Bitcoin wallet of your account is not in these figures.': 'Outra carteira Bitcoin da sua conta não está nestes valores.',
  '{0} other Bitcoin wallets of your account are not in these figures.': 'Outras {0} carteiras Bitcoin da sua conta não estão nestes valores.',
  'No token of FloFi’s list was found on the networks read.': 'Nenhum token da lista da FloFi foi encontrado nas redes lidas.',
  // Fees, rewards and risk
  'These positions may have more to collect than FloFi could read: {0}.': 'Estas posições podem ter mais a coletar do que a FloFi conseguiu ler: {0}.',
  'The rewards of these positions could not be read: {0}.': 'Não foi possível ler as recompensas destas posições: {0}.', 'Reward': 'Recompensa',
  'Fees and rewards to collect': 'Taxas e recompensas a coletar', 'Not in the total': 'Fora do total', '{0} in all': '{0} ao todo',
  '{0} in all (partial)': '{0} ao todo (parcial)',
  'Loan risk': 'Risco dos empréstimos', 'Past its limit': 'Além do limite',
  'and {0} more': 'e mais {0}',
  // Why an asset has no value
  'No verified price': 'Sem preço verificado', 'Price could not be read now': 'O preço não pôde ser lido agora', 'Balance could not be read': 'O saldo não pôde ser lido',
  'This token changes its own balances, so no value is calculated': 'Este token altera os próprios saldos, por isso nenhum valor é calculado',
  'Too little market to trust its price': 'Mercado pequeno demais para confiar no preço', 'Suspected spam': 'Suspeita de spam',
  // Sentences of a snapshot (domain/portfolio-snapshot-text.ts)
  'No total is shown because nothing that was read has a verified price.': 'Nenhum total é mostrado porque nada do que foi lido tem preço verificado.',
  'No total is shown because these assets have no verified price: {0}.': 'Nenhum total é mostrado porque estes ativos não têm preço verificado: {0}.',
  'No total is shown because balances could not be read: {0}.': 'Nenhum total é mostrado porque há saldos que não puderam ser lidos: {0}.',
  'No total is shown because tokens outside FloFi’s list could not all be checked: {0}.': 'Nenhum total é mostrado porque nem todos os tokens fora da lista da FloFi puderam ser verificados: {0}.',
  'No total is shown because DeFi positions could not all be read: {0}.': 'Nenhum total é mostrado porque nem todas as posições DeFi puderam ser lidas: {0}.',
  'No total is shown because FloFi reads no network of these wallets right now.': 'Nenhum total é mostrado porque a FloFi não lê nenhuma rede destas carteiras no momento.',
  'Net worth is not shown because debts could not be read: {0}.': 'O patrimônio líquido não é mostrado porque as dívidas não puderam ser lidas: {0}.',
  'Net worth is not shown because debts are read only for wallets you verified or linked. Not verified: {0}.':
    'O patrimônio líquido não é mostrado porque as dívidas só são lidas em carteiras que você verificou ou vinculou. Não verificada: {0}.',
  'Net worth is not shown because a debt has no price: {0}.': 'O patrimônio líquido não é mostrado porque uma dívida não tem preço: {0}.',
  'Balances could not be read: {0}.': 'Saldos que não puderam ser lidos: {0}.',
  'Some token balances could not be read: {0}.': 'Alguns saldos de tokens não puderam ser lidos: {0}.',
  'Tokens outside FloFi’s list could not all be checked: {0}.': 'Nem todos os tokens fora da lista da FloFi puderam ser verificados: {0}.',
  'DeFi positions could not be read: {0}.': 'Posições DeFi que não puderam ser lidas: {0}.',
  'DeFi positions were read only in part: {0}.': 'Posições DeFi lidas só em parte: {0}.',
  'FloFi does not read these protocols right now, so a deposit or a debt there is missing: {0}.': 'A FloFi não lê estes protocolos no momento, então falta um depósito ou uma dívida que exista neles: {0}.',
  'DeFi positions are read only for wallets you verified or linked. Not verified: {0}.': 'As posições DeFi só são lidas em carteiras que você verificou ou vinculou. Não verificada: {0}.',
  'These tokens stand for a position FloFi does not read, so their value is not counted: {0}.': 'Estes tokens representam uma posição que a FloFi não lê, por isso o valor deles não é contado: {0}.',
  'FloFi does not read these networks right now: {0}.': 'A FloFi não lê estas redes no momento: {0}.',
  'On these networks FloFi looks only for the tokens on its own list: {0}.': 'Nestas redes a FloFi procura só os tokens da própria lista: {0}.',
  'Health factor {0}. Liquidation starts below 1.': 'Fator de saúde {0}. A liquidação começa abaixo de 1.',
  'Loan to value {0}, with liquidation from {1}.': 'Empréstimo sobre a garantia em {0}, com liquidação a partir de {1}.',
  'Loan to value {0}.': 'Empréstimo sobre a garantia em {0}.', 'The limit could not be read.': 'O limite não pôde ser lido.',
});
