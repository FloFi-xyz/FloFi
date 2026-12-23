// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): Portuguese of the Portfolio page's snapshot (`appv2/portfolio-overview.tsx`) and of the sentences a snapshot says anywhere
 * (`domain/portfolio-snapshot-text.ts`), which an MCP host receives in both languages. New keys only: V2's catalog holds them, and no other page translates with it.
 */
export const portuguesePortfolioPage: Readonly<Record<string, string>> = Object.freeze({
  // The figures and their state
  'Net worth': 'Patrimônio líquido', 'Assets found': 'Ativos encontrados', 'In wallets': 'Em carteiras',
  'Complete': 'Completo', 'Partial': 'Parcial', 'Reading…': 'Lendo…', '{0} · partial': '{0} · parcial',
  'Everything FloFi looks for was read and priced.': 'Tudo o que a FloFi procura foi lido e tem preço.',
  'Everything in this figure was read and priced.': 'Tudo o que está neste valor foi lido e tem preço.',
  'Something is missing from this figure. See what below.': 'Falta algo neste valor. Veja o quê mais abaixo.',
  'Connected wallets only. Positions and your other wallets are still being read.': 'Só as carteiras conectadas. As posições e as suas outras carteiras ainda estão sendo lidas.',
  'The whole portfolio could not be read now. These are the balances of the connected wallets.': 'Não foi possível ler o portfólio inteiro agora. Estes são os saldos das carteiras conectadas.',
  'Read {0}': 'Lido em {0}', 'Oldest figure from {0}': 'Dado mais antigo de {0}',
  'Not known': 'Não se sabe',
  // Allocation
  'Allocation': 'Distribuição', 'By network': 'Por rede', 'By asset': 'Por ativo', 'By protocol': 'Por protocolo', 'Others': 'Outros',
  'Share of the assets that have a price, before debts.': 'Parte dos ativos que têm preço, antes das dívidas.',
  // Wallets
  'Connected here': 'Conectada aqui', 'In your account': 'Na sua conta', 'Not verified': 'Não verificada', 'Debt {0}': 'Dívida {0}',
  '1 more wallet of your account is not in these figures.': 'Mais 1 carteira da sua conta não está nestes valores.',
  '{0} more wallets of your account are not in these figures.': 'Mais {0} carteiras da sua conta não estão nestes valores.',
  'Your Bitcoin wallet is not in these figures: it could not be checked now.': 'A sua carteira Bitcoin não está nestes valores: não foi possível verificá-la agora.',
  'FloFi could not check now whether your account has a Bitcoin wallet. If it does, it is not in these figures.': 'A FloFi não conseguiu verificar agora se a sua conta tem uma carteira Bitcoin. Se tiver, ela não está nestes valores.',
  'Another Bitcoin wallet of your account is not in these figures.': 'Outra carteira Bitcoin da sua conta não está nestes valores.',
  '{0} other Bitcoin wallets of your account are not in these figures.': 'Outras {0} carteiras Bitcoin da sua conta não estão nestes valores.',
  'A debt may be missing': 'Pode faltar uma dívida',
  // Tokens outside the catalog
  'Tokens outside FloFi’s list': 'Tokens fora da lista da FloFi', 'Not verified by FloFi': 'Não verificado pela FloFi',
  'Anyone can create a token with any name, and FloFi has not checked these. Being listed here does not make one safe, or usable in a step.':
    'Qualquer pessoa pode criar um token com qualquer nome, e a FloFi não verificou estes. Aparecer aqui não torna um token seguro nem permite usá-lo em uma etapa.',
  '1 token hidden: suspected spam or too little market. Not counted.': '1 token oculto: suspeita de spam ou mercado muito pequeno. Não é contado.',
  '{0} tokens hidden: suspected spam or too little market. Not counted.': '{0} tokens ocultos: suspeita de spam ou mercado muito pequeno. Não são contados.',
  'Stands for a position FloFi does not read': 'Representa uma posição que a FloFi não lê',
  // Fees, rewards and risk
  'Fees and rewards to collect': 'Taxas e recompensas a coletar', 'Not in the total': 'Fora do total', '{0} in all': '{0} ao todo',
  '{0} in all (partial)': '{0} ao todo (parcial)', 'to collect': 'a coletar',
  'Loan risk': 'Risco dos empréstimos', 'Past its limit': 'Além do limite',
  // Coverage
  'What these figures leave out': 'O que estes valores deixam de fora', 'and {0} more': 'e mais {0}',
  'Your private balance is never part of these figures.': 'O seu saldo privado nunca faz parte destes valores.',
  // Why an asset has no value
  'No price found': 'Nenhum preço encontrado', 'Price could not be read now': 'O preço não pôde ser lido agora', 'Balance could not be read': 'O saldo não pôde ser lido',
  'This token changes its own balances, so no value is calculated': 'Este token altera os próprios saldos, por isso nenhum valor é calculado',
  'Too little market to trust its price': 'Mercado pequeno demais para confiar no preço', 'Suspected spam': 'Suspeita de spam',
  // Sentences of a snapshot (domain/portfolio-snapshot-text.ts)
  'No total is shown because nothing that was read has a price.': 'Nenhum total é mostrado porque nada do que foi lido tem preço.',
  'No total is shown because these assets have no price: {0}.': 'Nenhum total é mostrado porque estes ativos não têm preço: {0}.',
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
