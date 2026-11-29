// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (chat): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingChat: Readonly<Record<string, string>> = Object.freeze({
  // Comparison answers (domain/solana-lending-copilot.ts).
  'unavailable': 'indisponível',
  '{0} s old': 'há {0} s',
  '{0} min old': 'há {0} min',
  'base supply APR unavailable': 'APR base de supply indisponível',
  'base borrow APR unavailable': 'APR base de empréstimo indisponível',
  'base supply APR {0} (APY {1}, derived)': 'APR base de supply {0} (APY {1}, derivado)',
  'base borrow APR {0} (APY {1}, derived)': 'APR base de empréstimo {0} (APY {1}, derivado)',
  'incentives {0} APR, listed separately': 'incentivos {0} de APR, listados à parte',
  'incentives not included': 'incentivos não incluídos',
  'available liquidity {0}': 'liquidez disponível {0}',
  'available liquidity {0} {1}': 'liquidez disponível {0} {1}',
  'max LTV {0}, liquidation threshold {1}': 'LTV máximo {0}, limite de liquidação {1}',
  'slot {0}, {1}': 'slot {0}, {1}',
  'MOCKED data': 'dados MOCKED',
  'utilization {0}': 'utilização {0}',
  'Supplying {0} on Solana, ranked by the highest base supply APR:': 'Supply de {0} na Solana, ordenado pelo maior APR base de supply:',
  'Borrowing {0} against {1} collateral on Solana, ranked by the lowest base borrow APR:': 'Empréstimo de {0} com colateral de {1} na Solana, ordenado pelo menor APR base de empréstimo:',
  'Borrowing {0} on Solana, ranked by the lowest base borrow APR:': 'Empréstimo de {0} na Solana, ordenado pelo menor APR base de empréstimo:',
  'Not ranked: {0} — {1}.': 'Fora da ordem: {0} — {1}.',
  'not eligible': 'não elegível',
  '{0} data is unavailable right now ({1}); it is not compared.': 'Os dados da {0} estão indisponíveis agora ({1}); ela não foi comparada.',
  'No market is eligible right now.': 'Nenhum mercado está elegível agora.',
  'A Jupiter Lend Earn deposit is never collateral for a loan; a Kamino Lend deposit can back a Kamino Lend loan, and a Jupiter Lend Borrow vault takes its own collateral.':
    'Um depósito no Jupiter Lend Earn nunca é colateral de empréstimo; um depósito na Kamino Lend pode garantir um empréstimo na Kamino Lend, e um vault de Borrow da Jupiter Lend recebe o próprio colateral.',
  'Kamino Lend borrows against your whole obligation (cross-collateral); a Jupiter Lend vault is isolated (one collateral, one debt). Each protocol enforces its own liquidation limits.':
    'A Kamino Lend empresta contra toda a sua obrigação (colateral cruzado); um vault da Jupiter Lend é isolado (um colateral, uma dívida). Cada protocolo aplica os próprios limites de liquidação.',
  'APR is the protocol\'s base rate read on chain; APY is derived from it (continuous compounding). Incentives never change the order.':
    'APR é a taxa base do protocolo lida na rede; o APY é derivado dela (capitalização contínua). Incentivos nunca mudam a ordem.',
  'Rates are variable: this is a snapshot at the slot shown, not a promise of returns. FloFi does not choose for you: name the protocol you want.':
    'As taxas são variáveis: isto é um retrato no slot mostrado, não uma promessa de rendimento. O FloFi não escolhe por você: diga qual protocolo quer usar.',
  // Positions answers.
  'nothing': 'nada',
  'LTV {0}': 'LTV {0}',
  'LTV {0} (max LTV {1}, liquidation LTV {2})': 'LTV {0} (LTV máximo {1}, LTV de liquidação {2})',
  'Kamino Lend obligation {0}: supplied {1}; borrowed {2}; {3}': 'Obrigação da Kamino Lend {0}: depositado {1}; emprestado {2}; {3}',
  'shown read-only (FloFi does not manage this obligation)': 'mostrada só para leitura (o FloFi não gerencia esta obrigação)',
  'slot {0}': 'slot {0}',
  'debt ratio {0}': 'razão de dívida {0}',
  'debt ratio {0} (max LTV {1}, liquidation threshold {2})': 'razão de dívida {0} (LTV máximo {1}, limite de liquidação {2})',
  '{0} position {1}: collateral {2}; debt {3}; {4}': '{0} posição {1}: colateral {2}; dívida {3}; {4}',
  '{0}: {1} (no debt and no risk metric: Earn is never collateral)': '{0}: {1} (sem dívida e sem métrica de risco: o Earn nunca é colateral)',
  '{0}: position {1} is not shown ({2}).': '{0}: a posição {1} não é mostrada ({2}).',
  '{0}: partial or unavailable ({1}).': '{0}: parcial ou indisponível ({1}).',
  'Your lending positions on Solana (connected wallet):': 'Suas posições de empréstimo na Solana (carteira conectada):',
  'No Kamino Lend or Jupiter Lend positions were found for your connected Solana wallet.': 'Nenhuma posição na Kamino Lend ou na Jupiter Lend foi encontrada para a sua carteira Solana conectada.',
  'No Kamino Lend or Jupiter Lend positions were found where FloFi could read; coverage is partial:':
    'Nenhuma posição na Kamino Lend ou na Jupiter Lend foi encontrada onde o FloFi conseguiu ler; a cobertura é parcial:',
  'MOCKED data (loopback harness), not a mainnet read.': 'Dados MOCKED (harness local), não uma leitura da mainnet.',
  'Risk is shown in each protocol\'s own terms; FloFi shows no Aave-style health factor for them.':
    'O risco aparece nos termos de cada protocolo; o FloFi não mostra um health factor no estilo da Aave para eles.',
  'FloFi cannot read Kamino Lend or Jupiter Lend data here. Open FloFi with your Solana wallet connected to see it.':
    'O FloFi não consegue ler dados da Kamino Lend ou da Jupiter Lend aqui. Abra o FloFi com a sua carteira Solana conectada para ver.',
  'Connect your Solana wallet to read your Kamino Lend and Jupiter Lend positions.': 'Conecte sua carteira Solana para ler suas posições na Kamino Lend e na Jupiter Lend.',
  // Comparison reason and notice tables.
  'market unavailable': 'mercado indisponível',
  'does not take this operation': 'não aceita esta operação',
  'not read from the chain': 'não lido da rede',
  'data too old to rank': 'dados antigos demais para ordenar',
  'a Borrow vault collateral deposit: it backs a loan and earns no supply rate there': 'um depósito de colateral em vault de Borrow: garante um empréstimo e não rende taxa de supply ali',
  'rate unavailable': 'taxa indisponível',
  'protocol cap reached': 'limite do protocolo atingido',
  'not enough available liquidity': 'liquidez disponível insuficiente',
  'Kamino Lend: only Main Market obligations FloFi can manage were searched; other obligations may exist.':
    'Kamino Lend: só foram buscadas obrigações do Main Market que o FloFi pode gerenciar; podem existir outras.',
  'Jupiter Lend: vault positions could not be searched here; Earn deposits are shown.': 'Jupiter Lend: as posições em vault não puderam ser buscadas aqui; os depósitos no Earn são mostrados.',
  // Requests FloFi does not offer.
  'FloFi does not offer leveraged lending, Multiply or loops on Kamino Lend or Jupiter Lend. You can Supply, Borrow, Repay and Withdraw as separate steps you review.':
    'O FloFi não oferece empréstimo alavancado, Multiply nem loops na Kamino Lend ou na Jupiter Lend. Você pode fazer Supply, Borrow, Repay e Withdraw como passos separados que você revisa.',
  'FloFi does not move or refinance a position between lending protocols. You can repay and withdraw on one protocol, then supply and borrow on the other, each as its own reviewed step.':
    'O FloFi não move nem refinancia uma posição entre protocolos de empréstimo. Você pode pagar e retirar em um protocolo e depois fazer supply e borrow no outro, cada um como um passo revisado.',
  'Lending on Kamino Lend and Jupiter Lend is not automated in FloFi. You can Supply, Borrow, Repay or Withdraw now, reviewed and signed by your wallet.':
    'Empréstimos na Kamino Lend e na Jupiter Lend não são automatizados no FloFi. Você pode fazer Supply, Borrow, Repay ou Withdraw agora, revisados e assinados pela sua carteira.',
  // Copilot planning (domain/copilot-authoring.ts).
  'Connect your Solana wallet so FloFi can read your position, or tell me the exact amount.': 'Conecte sua carteira Solana para o FloFi ler sua posição, ou me diga o valor exato.',
  'Connect your Solana wallet so FloFi can read your positions, or name the protocol: Kamino Lend or Jupiter Lend.':
    'Conecte sua carteira Solana para o FloFi ler suas posições, ou diga o protocolo: Kamino Lend ou Jupiter Lend.',
  'Reading your Kamino Lend and Jupiter Lend positions…': 'Lendo suas posições na Kamino Lend e na Jupiter Lend…',
  'FloFi could not read your lending position here. Tell me the exact amount.': 'O FloFi não conseguiu ler sua posição de empréstimo aqui. Me diga o valor exato.',
  'FloFi could not read your lending positions here. Which protocol: Kamino Lend or Jupiter Lend?': 'O FloFi não conseguiu ler suas posições de empréstimo aqui. Qual protocolo: Kamino Lend ou Jupiter Lend?',
  'On Solana the wallet that signs owns the lending position: FloFi takes no beneficiary for Kamino Lend or Jupiter Lend.':
    'Na Solana, a carteira que assina é a dona da posição de empréstimo: o FloFi não aceita beneficiário na Kamino Lend nem na Jupiter Lend.',
  'Kamino Lend and Jupiter Lend run on Solana mainnet-beta only (real funds); FloFi offers no test network for them.':
    'A Kamino Lend e a Jupiter Lend rodam só na Solana mainnet-beta (fundos reais); o FloFi não oferece rede de teste para elas.',
  'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3.': 'A Kamino Lend e a Jupiter Lend estão só na Solana. Na {0}, o FloFi faz empréstimos pela Aave V3.',
  'Aave V3 is not on Solana in FloFi. On Solana you can lend with Kamino Lend or Jupiter Lend; Aave V3 is on Ethereum, Base and Arbitrum One.':
    'A Aave V3 não está na Solana no FloFi. Na Solana você pode usar a Kamino Lend ou a Jupiter Lend; a Aave V3 está na Ethereum, na Base e na Arbitrum One.',
  'You named Kamino Lend and Jupiter Lend. Which one should this {0} use? FloFi does not choose for you.':
    'Você citou a Kamino Lend e a Jupiter Lend. Qual delas este {0} deve usar? O FloFi não escolhe por você.',
  '{0} is not offered for Kamino Lend or Jupiter Lend in FloFi. On Solana they lend SOL, USDC and USDT.':
    '{0} não é oferecido na Kamino Lend nem na Jupiter Lend no FloFi. Na Solana elas operam SOL, USDC e USDT.',
  'Using your existing SOL collateral position: {0} ({1}), the only one FloFi found.': 'Usando sua posição existente com colateral em SOL: {0} ({1}), a única que o FloFi encontrou.',
  'You have SOL collateral on more than one position. Which one should this borrow use?': 'Você tem colateral em SOL em mais de uma posição. Qual delas este borrow deve usar?',
  'FloFi found no Kamino Lend or Jupiter Lend debt to repay in your connected Solana wallet.': 'O FloFi não encontrou dívida na Kamino Lend nem na Jupiter Lend para pagar na sua carteira Solana conectada.',
  'FloFi found no Kamino Lend or Jupiter Lend deposit to withdraw in your connected Solana wallet.': 'O FloFi não encontrou depósito na Kamino Lend nem na Jupiter Lend para retirar na sua carteira Solana conectada.',
  'Which lending protocol on Solana: Kamino Lend or Jupiter Lend? FloFi does not choose for you; ask me to compare their rates first if you like.':
    'Qual protocolo de empréstimo na Solana: Kamino Lend ou Jupiter Lend? O FloFi não escolhe por você; se quiser, peça antes para eu comparar as taxas.',
  '{0} does not {1} {2} in FloFi. It offers {3} for this; Kamino Lend lends SOL, USDC and USDT.': 'A {0} não faz {1} de {2} no FloFi. Ela oferece {3} para isso; a Kamino Lend opera SOL, USDC e USDT.',
  'A {0} takes an exact amount. Tell me how much.': 'Um {0} precisa de um valor exato. Me diga quanto.',
  'FloFi found no {0} debt to repay in your connected Solana wallet.': 'O FloFi não encontrou dívida na {0} para pagar na sua carteira Solana conectada.',
  'FloFi found no {0} deposit to withdraw in your connected Solana wallet.': 'O FloFi não encontrou depósito na {0} para retirar na sua carteira Solana conectada.',
  'You have more than one {0} debt. Which one?': 'Você tem mais de uma dívida na {0}. Qual delas?',
  'You have more than one {0} deposit. Which one?': 'Você tem mais de um depósito na {0}. Qual deles?',
  'Which asset should this {0} on {1} use?': 'Qual ativo este {0} na {1} deve usar?',
  'That market does not {0} {1} on {2}.': 'Esse mercado não faz {0} de {1} na {2}.',
  'A Jupiter Lend Earn deposit is never collateral. To borrow against SOL on Jupiter Lend, supply it to a Borrow vault (SOL/USDC or SOL/USDT).':
    'Um depósito no Jupiter Lend Earn nunca é colateral. Para pegar emprestado contra SOL na Jupiter Lend, faça supply em um vault de Borrow (SOL/USDC ou SOL/USDT).',
  'How much {0} should this {1} on {2} use?': 'Quanto {0} este {1} na {2} deve usar?',
  '{0} on Solana: {1}.': '{0} na Solana: {1}.',
  'Repay all: FloFi read a debt of {0} {1}; you authorize at most {2} {1} (room for interest until it lands). Whether any debt is left is reported after it lands.':
    'Pagar tudo: o FloFi leu uma dívida de {0} {1}; você autoriza no máximo {2} {1} (margem para os juros até a confirmação). Se ainda restar dívida, isso é informado depois da confirmação.',
  'Withdraw all: expected {0} {1}, your whole deposit as read; it runs only when the position has no debt.':
    'Retirar tudo: esperado {0} {1}, todo o seu depósito como lido; só é executado quando a posição não tem dívida.',
  'Half of the {0} {1} FloFi read, rounded down: {2} {1}.': 'Metade dos {0} {1} que o FloFi leu, arredondada para baixo: {2} {1}.',
  'A Jupiter Lend Earn deposit earns yield and is never collateral for a loan.': 'Um depósito no Jupiter Lend Earn rende e nunca é colateral de empréstimo.',
  'Position: your connected Solana wallet\'s single position in this market, bound at Review.': 'Posição: a única posição da sua carteira Solana conectada neste mercado, vinculada na Review.',
  'Jupiter Lend Earn only takes deposits and withdrawals; borrowing on Jupiter Lend uses a Borrow vault (SOL/USDC or SOL/USDT).':
    'O Jupiter Lend Earn só aceita depósitos e saques; empréstimos na Jupiter Lend usam um vault de Borrow (SOL/USDC ou SOL/USDT).',
  '{0} has more than one market for {1} {2}. Which one? (A Jupiter Lend Earn deposit is never collateral.)':
    'A {0} tem mais de um mercado para {1} de {2}. Qual deles? (Um depósito no Jupiter Lend Earn nunca é colateral.)',
  'Kamino Lend and Jupiter Lend are on Solana only; on Ethereum, Base and Arbitrum One FloFi lends through Aave V3.':
    'A Kamino Lend e a Jupiter Lend estão só na Solana; na Ethereum, na Base e na Arbitrum One o FloFi faz empréstimos pela Aave V3.',
  '{0} read at {1}.': '{0} lida em {1}.',
  '{0} owed on {1} ({2})': '{0} devidos em {1} ({2})',
  '{0} supplied on {1} ({2})': '{0} depositados em {1} ({2})',
  // Goals that name Kamino Lend / Jupiter Lend (domain/copilot-conversation.ts `solanaLendingGoal`).
  'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3; to use {1}, supply on Solana (bridge there first if your funds are elsewhere).':
    'A Kamino Lend e a Jupiter Lend estão só na Solana. Na {0}, o FloFi faz empréstimos pela Aave V3; para usar a {1}, faça o supply na Solana (com uma bridge antes, se os seus fundos estiverem em outra rede).',
  'You named Kamino Lend and Jupiter Lend. Name one protocol for this supply; FloFi does not choose for you (ask me to compare their rates first if you like).':
    'Você citou a Kamino Lend e a Jupiter Lend. Diga um protocolo para este supply; o FloFi não escolhe por você (se quiser, peça antes que eu compare as taxas).',
  // A chat channel reads positions only for the linked Solana wallet (domain/solana-lending-copilot.ts).
  'This chat is not linked to a Solana wallet, so FloFi cannot read your Kamino Lend and Jupiter Lend positions here. See them on the FloFi Dashboard, or link this chat to your Solana wallet (FloFi Automations → Notifications) and ask again.':
    'Este chat não está vinculado a uma carteira Solana, então o FloFi não consegue ler aqui suas posições na Kamino Lend e na Jupiter Lend. Veja-as no Dashboard do FloFi, ou vincule este chat à sua carteira Solana (FloFi Automações → Notificações) e pergunte de novo.',
  // An edit of a "repay all" / "withdraw all" step keeps it whole (domain/copilot-authoring.ts).
  'Still repay all: you authorize at most {0} {1}. Whether any debt is left is reported after it lands. Say "exactly" for an exact amount instead.':
    'Continua pagando tudo: você autoriza no máximo {0} {1}. Se ainda restar dívida, isso é informado depois da confirmação. Diga "exatamente" para um valor exato.',
  'Still withdraw all: expected {0} {1}; it runs only when the position has no debt. Say "exactly" for an exact amount instead.':
    'Continua retirando tudo: esperado {0} {1}; só é executado quando a posição não tem dívida. Diga "exatamente" para um valor exato.',
});
