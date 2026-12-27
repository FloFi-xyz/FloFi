// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04, A06, A07): Portuguese of the portfolio answers in the chat and in Telegram (`domain/portfolio-chat.ts`), new keys only. The sentences a snapshot
 * says about itself (`domain/portfolio-snapshot-text.ts`) are written once, with the Portfolio page's words, and taken from there.
 */
import { portuguesePortfolioPage } from './pt-portfolio-page';

const SHARED: ReadonlySet<string> = new Set(['No verified price', 'Price could not be read now', 'Balance could not be read', 'This token changes its own balances, so no value is calculated',
  'Too little market to trust its price', 'Suspected spam', 'Complete', 'Partial', 'Net worth']);
const said = Object.fromEntries(Object.entries(portuguesePortfolioPage).filter(([key]) => SHARED.has(key) || / .*\.$/.test(key)));
export const portuguesePortfolioChat: Readonly<Record<string, string>> = Object.freeze({
  ...said,
  // The first sentence of an answer: what there is, in one figure
  'You have {0}{1}': 'Você tem {0}{1}', 'You have at least {0}{1}': 'Você tem pelo menos {0}{1}',
  'You have {0} and owe {1}{2}': 'Você tem {0} e deve {1}{2}', 'You have at least {0} and owe {1}{2}': 'Você tem pelo menos {0} e deve {1}{2}',
  'You have {0} and owe {1}: {2} net{3}': 'Você tem {0} e deve {1}: {2} líquidos{3}', 'You have at least {0} and owe {1}: {2} net{3}': 'Você tem pelo menos {0} e deve {1}: {2} líquidos{3}',
  'No total can be shown{0}': 'Nenhum total pode ser mostrado{0}', 'Nothing was found{0}': 'Nada foi encontrado{0}', 'Nothing was found in what could be read{0}': 'Nada foi encontrado no que pôde ser lido{0}',
  'You have no {0}{1}': 'Você não tem {0}{1}', 'No {0} was found in what could be read{1}': 'Nenhum saldo de {0} foi encontrado no que pôde ser lido{1}',
  'You have {0}, worth {1}{2}': 'Você tem {0}, que valem {1}{2}', 'You have {0} in {1}{2}': 'Você tem {0} em {1}{2}', 'You have at least {0} in {1}{2}': 'Você tem pelo menos {0} em {1}{2}',
  'You have {0} that FloFi does not verify, worth {1}{2}': 'Você tem {0} que a FloFi não verifica, que valem {1}{2}', 'You have {0} that FloFi does not verify{1}': 'Você tem {0} que a FloFi não verifica{1}',
  'You have {0} in {1} that FloFi does not verify{2}': 'Você tem {0} em {1} que a FloFi não verifica{2}', 'No {0} is counted in your portfolio{1}': 'Nenhum {0} é contado no seu portfólio{1}', 'You owe {0}.': 'Você deve {0}.',
  // What was asked for and no report does
  'FloFi cannot leave a part out here, so this is about everything you have.': 'A FloFi não consegue deixar uma parte fora aqui, então isto é sobre tudo o que você tem.',
  'FloFi cannot leave a part out of a total, so this is everything you have, part by part.': 'A FloFi não consegue deixar uma parte fora de um total, então isto é tudo o que você tem, parte por parte.',
  'FloFi shows values in US dollars only.': 'A FloFi mostra valores somente em dólares dos EUA.', 'This is what you have now: FloFi does not show what you had on an earlier date.': 'Isto é o que você tem agora: a FloFi não mostra o que você tinha em uma data anterior.',
  'There is no wallet {0} in this answer: one wallet was read.': 'Não há carteira {0} nesta resposta: uma carteira foi lida.', 'There is no wallet {0} in this answer: {1} wallets were read.': 'Não há carteira {0} nesta resposta: {1} carteiras foram lidas.',
  // The total and its parts
  'Your portfolio': 'Seu portfólio', 'In your wallets': 'Nas suas carteiras', 'In DeFi': 'Em DeFi', 'debt {0}': 'dívida {0}', 'no value': 'sem valor',
  'Your assets by network': 'Seus ativos por rede', 'Your assets by token': 'Seus ativos por token', '{0} others': '{0} outros', 'Share': 'Parte',
  'The largest token is {0} of the assets that have a price.': 'O maior token é {0} dos ativos que têm preço.',
  'The largest token is {0} of the assets that have a price, and the three largest {1}.': 'O maior token é {0} dos ativos que têm preço, e os três maiores são {1}.',
  'That is {0} of your assets with a price{1}.': 'Isso é {0} dos seus ativos com preço{1}.',
  'at least {0}': 'pelo menos {0}', '…and {0} more positions, without a value.': '…e mais {0} posições, sem valor.', '…and {0} more positions, worth {1} together.': '…e mais {0} posições, que valem {1} juntas.',
  '…and 1 more position, without a value.': '…e mais 1 posição, sem valor.', '…and 1 more position, worth {0}.': '…e mais 1 posição, que vale {0}.', '…and 1 more position, worth {0}, with {1} owed on it.': '…e mais 1 posição, que vale {0}, com {1} de dívida nela.',
  '…and {0} more positions, worth {1} together, with {2} owed on them.': '…e mais {0} posições, que valem {1} juntas, com {2} de dívida nelas.',
  '…and {0} more, without a value.': '…e mais {0}, sem valor.', '…and {0} more, worth {1} together.': '…e mais {0}, que valem {1} juntos.',
  // Tokens and where they are
  'Stablecoins': 'Stablecoins', 'Your tokens{0}': 'Seus tokens{0}', 'No tokens were found in your wallets{0}': 'Nenhum token foi encontrado nas suas carteiras{0}',
  'No tokens were found in what could be read{0}': 'Nenhum token foi encontrado no que pôde ser lido{0}', 'Also in DeFi positions: {0}.': 'E também em posições DeFi: {0}.', 'Where': 'Onde', 'Why': 'Motivo',
  'not verified': 'não verificado', 'In the wallet': 'Na carteira', 'Position token': 'Token de posição', 'Deposit': 'Depósito', 'Liquidity': 'Liquidez',
  'You also owe {0}.': 'Você também deve {0}.', 'Tokens that use the same name and that FloFi does not verify: {0}. They are not counted here.': 'Tokens que usam o mesmo nome e que a FloFi não verifica: {0}. Eles não são contados aqui.',
  'Stablecoins that FloFi does not verify: {0}, worth {1}. They are not counted here.': 'Stablecoins que a FloFi não verifica: {0}, que valem {1}. Elas não são contadas aqui.', 'No {0} is in your wallets{1}': 'Nenhum {0} está nas suas carteiras{1}',
  // BUILD-FLOFI-UFA-002: what can be used, and why the rest cannot
  'Available in your wallets: up to {0}{1}': 'Disponível nas suas carteiras: até {0}{1}', 'Available, of what was checked: {0}{1}': 'Disponível, do que foi conferido: {0}{1}',
  'What you can use could not be confirmed{0}': 'Não foi possível confirmar quanto você pode usar{0}', '{0}, worth {1}': '{0}, no valor de {1}', 'You can use {0}: {1} free on {2}': 'Você pode usar {0}: {1} livres em {2}',
  'You do not have {0} available{1}': 'Você não tem {0} para usar{1}', 'FloFi could not confirm that you have {0} available{1}': 'A FloFi não conseguiu confirmar que você tem {0} para usar{1}',
  'You have {0} available, but not in one place{1}': 'Você tem {0} para usar, mas não em um lugar só{1}',
  'Estimate, before fees and the simulation.': 'Estimativa, antes das taxas e da simulação.', 'not known': 'não se sabe', '…and {0} more.': '…e mais {0}.',
  'Reserved: {0}.': 'Reservado: {0}.', 'Network fees: {0}.': 'Taxas de rede: {0}.', 'Frozen: {0}.': 'Congelado: {0}.',
  'Outside FloFi: {0}{1}': 'Fora da FloFi: {0}{1}',
  'Outside FloFi: {0}.': 'Fora da FloFi: {0}.', 'In transit: {0}.': 'Em trânsito: {0}.',
  'An operation is still being confirmed.': 'Há uma operação sendo confirmada.', 'Open operations not checked.': 'Operações em andamento não conferidas.',
  'Verify or link this wallet: {0}.': 'Verifique ou vincule esta carteira: {0}.',
  'Available in your wallets: {0}{1}': 'Disponível nas suas carteiras: {0}{1}', 'Available in your wallets: at least {0}{1}': 'Disponível nas suas carteiras: pelo menos {0}{1}',
  'What is in your wallets has no value to show{0}': 'O que está nas suas carteiras não tem valor para mostrar{0}',
  'Without a price{0}': 'Sem preço{0}', 'Every balance that was read has a price{0}': 'Todo saldo que foi lido tem preço{0}', 'None of these is in your total.': 'Nenhum destes está no seu total.',
  // Wallets
  'State': 'Estado', 'connected here': 'conectada aqui', 'in your account': 'na sua conta', 'wallets connected here': 'carteiras conectadas aqui', 'other wallets of your account': 'outras carteiras da sua conta',
  '{0} in each wallet{1}': '{0} em cada carteira{1}', '{0} in each wallet: {1}{2}': '{0} em cada carteira: {1}{2}',
  'One wallet was read{0}': 'Uma carteira foi lida{0}', '{0} wallets were read{1}': '{0} carteiras foram lidas{1}',
  'FloFi knows no other wallet of yours: every wallet connected here or in your account was already counted.': 'A FloFi não conhece outra carteira sua: todas as carteiras conectadas aqui ou na sua conta já foram contadas.',
  // Positions, debt, fees and rates
  'DeFi positions': 'Posições DeFi', 'Your DeFi positions{0}': 'Suas posições DeFi{0}', 'Your DeFi positions: {0}{1}': 'Suas posições DeFi: {0}{1}',
  'Your DeFi positions: {0}, and {1} of debt{2}': 'Suas posições DeFi: {0}, e {1} de dívida{2}', 'Rate or range now': 'Taxa ou faixa agora', 'Rate now': 'Taxa agora', '{0} APY': '{0} de APY', 'rate not read': 'taxa não lida',
  'You have no positions in the protocols FloFi reads{0}': 'Você não tem posições nos protocolos que a FloFi lê{0}', 'No position was found in what could be read{0}': 'Nenhuma posição foi encontrada no que pôde ser lido{0}',
  'You owe {0}{1}': 'Você deve {0}{1}', 'You owe at least {0}{1}': 'Você deve pelo menos {0}{1}', 'Your debt has no value to show{0}': 'A sua dívida não tem valor para mostrar{0}',
  'You have no debt in the protocols FloFi reads{0}': 'Você não tem dívida nos protocolos que a FloFi lê{0}', 'No debt was found in what could be read{0}': 'Nenhuma dívida foi encontrada no que pôde ser lido{0}',
  'You have {0} deposited in positions that owe {1}{2}': 'Você tem {0} depositados em posições com dívida de {1}{2}', 'You owe {0}, and no {1} is owed or deposited there{2}': 'Você deve {0}, e não há {1} devido nem depositado ali{2}',
  'You owe {0}, with {1} deposited in the same positions{2}': 'Você deve {0}, com {1} depositados nas mesmas posições{2}', 'Your deposits there, which back no loan that was read:': 'Os seus depósitos ali, que não garantem nenhum empréstimo que foi lido:',
  'A debt limits how much of its deposit can be withdrawn.': 'Uma dívida limita quanto do depósito dela pode ser retirado.',
  '…and {0} more loans.': '…e mais {0} empréstimos.', 'Its risk could not be read.': 'O risco dela não pôde ser lido.', 'Loan to value': 'Empréstimo sobre a garantia', 'Liquidation from': 'Liquidação a partir de',
  'Fees to collect': 'Taxas a coletar', 'Rewards to collect': 'Recompensas a coletar', 'Fees and rewards to collect{0}': 'Taxas e recompensas a coletar{0}', 'Fees and rewards to collect: {0}{1}': 'Taxas e recompensas a coletar: {0}{1}',
  'No fees or rewards were found in what could be read{0}': 'Nenhuma taxa ou recompensa foi encontrada no que pôde ser lido{0}',
  'Highest rate among the positions that could be read: {0} on {1}{2}': 'Maior taxa entre as posições que puderam ser lidas: {0} em {1}{2}', 'No rate was found in what could be read{0}': 'Nenhuma taxa foi encontrada no que pôde ser lido{0}',
  'Liquidity that is locked for good is in no total.': 'A liquidez travada para sempre não entra em nenhum total.',
  'Rewards in tokens FloFi does not count: {0}.': 'Recompensas em tokens que a FloFi não conta: {0}.',
  'The protocol does not let some of these rewards be claimed yet.': 'O protocolo ainda não deixa resgatar algumas destas recompensas.',
  'No fees or rewards to collect were found{0}': 'Nenhuma taxa ou recompensa a coletar foi encontrada{0}', 'They are not part of your total until you collect them.': 'Elas não fazem parte do seu total até você coletar.',
  'Highest rate among your positions now: {0} on {1}{2}': 'Maior taxa entre as suas posições agora: {0} em {1}{2}', 'None of your positions has a rate FloFi can read now{0}': 'Nenhuma das suas posições tem uma taxa que a FloFi consiga ler agora{0}',
  'Deposits whose rate could not be read: {0}.': 'Depósitos cuja taxa não pôde ser lida: {0}.', 'Rates change all the time. This is the order they are in now, not advice.': 'As taxas mudam o tempo todo. Esta é a ordem em que estão agora, não uma recomendação.',
  'Your liquidity positions are not in this order: what they earn comes from trades in the pool, and FloFi states no rate for it.': 'As suas posições de liquidez não entram nesta ordem: o que elas rendem vem das trocas no pool, e a FloFi não informa uma taxa para isso.',
  // What is not in the answer
  'Could not be read now: {0}.': 'Não foi possível ler agora: {0}.', 'Verify or link this wallet to see its DeFi positions: {0}.': 'Verifique ou vincule esta carteira para ver as posições DeFi dela: {0}.',
  'Your Bitcoin wallet could not be checked now.': 'Não foi possível verificar a sua carteira Bitcoin agora.', 'No wallet for {0} is connected or in your account.': 'Nenhuma carteira para {0} está conectada ou na sua conta.',
  'No Bitcoin wallet is connected or in your account.': 'Nenhuma carteira Bitcoin está conectada ou na sua conta.', 'Balances without a price: {0}. Ask "show what has no price".': 'Saldos sem preço: {0}. Peça "mostra o que não tem preço".',
  'Wallets of your account not in this answer: {0}.': 'Carteiras da sua conta fora desta resposta: {0}.', 'For Jupiter Perps, ask "show my open perpetual positions".': 'Para o Jupiter Perps, peça "mostra minhas posições perpétuas abertas".',
  // BUILD-BITCOIN-WALLET-005 (P07): native bitcoin, in the chat, in Telegram and on the Portfolio page.
  'Native bitcoin waiting to confirm: {0}. It is not in these figures yet.': 'Bitcoin nativo aguardando confirmação: {0}. Ainda não está nestes valores.',
  'Native bitcoin you can spend now: {0}.': 'Bitcoin nativo que você pode gastar agora: {0}.', 'Reserved by your transfers in progress: {0}.': 'Reservado pelas suas transferências em andamento: {0}.',
  'Protected or in use, because it is being spent, carries another asset or is not verified yet: {0}.':
    'Protegido ou em uso, porque está sendo gasto, carrega outro ativo ou ainda não foi verificado: {0}.',
  'What you can spend of your native bitcoin could not be read now.': 'Não foi possível ler agora quanto do seu bitcoin nativo pode ser gasto.',
  'Native bitcoin': 'Bitcoin nativo', 'Spendable now': 'Disponível agora',
  'Protected or in use: being spent, carrying another asset, or not verified yet': 'Protegido ou em uso: sendo gasto, com outro ativo, ou ainda não verificado',
  'Waiting to confirm: {0}, not in the total': 'Aguardando confirmação: {0}, fora do total', 'This wallet only receives for now': 'Por enquanto, esta carteira só recebe',
  'No profit or loss is shown: FloFi does not know what this bitcoin cost.': 'Não mostramos lucro ou prejuízo: a FloFi não sabe quanto este bitcoin custou.',
  'Jupiter Perps positions are not part of this.': 'As posições do Jupiter Perps não fazem parte disto.',
  'Test data: these balances or prices come from a test, not from the public network.': 'Dados de teste: estes saldos ou preços vêm de um teste, não da rede pública.',
  'Read only: nothing was proposed, signed or sent.': 'Somente leitura: nada foi proposto, assinado ou enviado.',
  // No report
  'Connect a wallet, or sign in to your FloFi account, to see this. FloFi reads your public balances: no signature is needed.': 'Conecte uma carteira, ou entre na sua conta FloFi, para ver isto. A FloFi lê os seus saldos públicos: nenhuma assinatura é necessária.',
  'Connect your EVM wallet, or sign in to your FloFi account, to see what you have on {0}. FloFi reads your public balances: no signature is needed.':
    'Conecte a sua carteira EVM, ou entre na sua conta FloFi, para ver o que você tem em {0}. A FloFi lê os seus saldos públicos: nenhuma assinatura é necessária.',
  'Connect your Solana wallet, or sign in to your FloFi account, to see what you have there. FloFi reads your public balances: no signature is needed.':
    'Conecte a sua carteira Solana, ou entre na sua conta FloFi, para ver o que você tem lá. A FloFi lê os seus saldos públicos: nenhuma assinatura é necessária.',
  'Sign in to your FloFi account and verify your Bitcoin wallet in Portfolio to see its balance here.': 'Entre na sua conta FloFi e verifique a sua carteira Bitcoin em Portfólio para ver o saldo dela aqui.',
  'Too many balance reads are running right now. Ask again in a minute.': 'Muitas leituras de saldo estão em andamento agora. Pergunte de novo em um minuto.',
  'Your balances did not arrive in time, so FloFi shows no figure. Ask again in a moment.': 'Os seus saldos não chegaram a tempo, então a FloFi não mostra nenhum valor. Pergunte de novo em instantes.',
  'Your balances could not be read right now, so FloFi shows no figure. Ask again in a moment.': 'Os seus saldos não puderam ser lidos agora, então a FloFi não mostra nenhum valor. Pergunte de novo em instantes.',
  'FloFi does not read balances on {0}. It reads Ethereum, Base, Arbitrum One, Robinhood Chain, Solana and Bitcoin.': 'A FloFi não lê saldos em {0}. Ela lê Ethereum, Base, Arbitrum One, Robinhood Chain, Solana e Bitcoin.',
  'FloFi does not read positions on {0}, so anything you have there is in no total. It reads Aave V3, Uniswap V3, Orca, Raydium, Kamino Lend and Jupiter Lend.':
    'A FloFi não lê posições em {0}, então o que você tiver lá não está em nenhum total. Ela lê Aave V3, Uniswap V3, Orca, Raydium, Kamino Lend e Jupiter Lend.',
  // The analysis of price moves (domain/portfolio-intelligence-chat.ts): one price policy, the verified feed first
  'A verified Chainlink price is used first; CoinGecko\'s fills in the rest.': 'Um preço verificado da Chainlink é usado primeiro; o da CoinGecko completa o resto.',
  'SOL, USDC and USDT are valued by this deployment\'s verified Chainlink feed; CoinGecko values the rest.': 'SOL, USDC e USDT são avaliados pelo feed verificado da Chainlink desta instalação; a CoinGecko avalia o resto.',
  // Telegram
  'This chat shows what you hold now, not price moves or PnL: ask for those in the FloFi app.': 'Este chat mostra o que você tem agora, não variações de preço nem PnL: peça isso no app da FloFi.',
  'A token whose name is not safe to send was left out here.': 'Um token cujo nome não é seguro enviar ficou de fora aqui.',
  'This chat cannot read your portfolio. Open Portfolio in the FloFi app to see it.': 'Este chat não consegue ler o seu portfólio. Abra Portfólio no app da FloFi para vê-lo.',
});
