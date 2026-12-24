// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (chat): Portuguese for Kamino Lend / Jupiter Lend (new keys only). */
export const portugueseSolanaLendingChat: Readonly<Record<string, string>> = Object.freeze({
  // Comparison answers (domain/solana-lending-copilot.ts).
  'unavailable': 'indisponível',
  '{0} s old': 'há {0} s',
  '{0} min old': 'há {0} min',
  'base supply APR unavailable': 'APR base de depósito indisponível',
  'base borrow APR unavailable': 'APR base de empréstimo indisponível',
  'base supply APR {0} (APY {1}, derived)': 'APR base de depósito {0} (APY {1}, derivado)',
  'base borrow APR {0} (APY {1}, derived)': 'APR base de empréstimo {0} (APY {1}, derivado)',
  'incentives {0} APR, listed separately': 'incentivos {0} de APR, listados à parte',
  'incentives not included': 'incentivos não incluídos',
  'available liquidity {0} {1}': 'liquidez disponível {0} {1}',
  'available liquidity: unavailable': 'liquidez disponível: indisponível',
  'max LTV {0}, liquidation threshold {1}': 'LTV máximo {0}, limite de liquidação {1}',
  'slot {0}, {1}': 'slot {0}, {1}',
  'MOCKED data': 'dados MOCKED',
  'utilization {0}': 'utilização {0}',
  'Supplying {0} on Solana, ranked by the highest base supply APR:': 'Depósito de {0} na Solana, ordenado pelo maior APR base de depósito:',
  'Borrowing {0} against {1} collateral on Solana, ranked by the lowest base borrow APR:': 'Empréstimo de {0} com garantia em {1} na Solana, ordenado pelo menor APR base de empréstimo:',
  'Borrowing {0} on Solana, ranked by the lowest base borrow APR:': 'Empréstimo de {0} na Solana, ordenado pelo menor APR base de empréstimo:',
  'Not ranked: {0} — {1}.': 'Fora da ordem: {0} — {1}.',
  'not eligible': 'não elegível',
  '{0} data is unavailable right now ({1}); it is not compared.': 'Os dados do {0} estão indisponíveis agora ({1}); ele não foi comparado.',
  'No market is eligible right now.': 'Nenhum mercado está elegível agora.',
  'A Jupiter Lend Earn deposit is never collateral for a loan; a Kamino Lend deposit can back a Kamino Lend loan, and a Jupiter Lend Borrow vault takes its own collateral.':
    'Um depósito no Jupiter Lend Earn nunca é garantia de empréstimo; um depósito no Kamino Lend pode garantir um empréstimo no Kamino Lend, e um cofre de empréstimo do Jupiter Lend recebe a própria garantia.',
  'Kamino Lend borrows against your whole obligation (cross-collateral); a Jupiter Lend vault is isolated (one collateral, one debt). Each protocol enforces its own liquidation limits.':
    'O Kamino Lend empresta contra toda a sua obrigação (garantia cruzada); um cofre do Jupiter Lend é isolado (uma garantia, uma dívida). Cada protocolo aplica os próprios limites de liquidação.',
  'APR is the protocol\'s base rate read on chain; APY is derived from it (continuous compounding). Incentives never change the order.':
    'APR é a taxa base do protocolo lida na rede; o APY é derivado dela (capitalização contínua). Incentivos nunca mudam a ordem.',
  'Rates are variable: this is a snapshot at the slot shown, not a promise of returns. FloFi does not choose for you: name the protocol you want.':
    'As taxas são variáveis: isto é um retrato no slot mostrado, não uma promessa de rendimento. A FloFi não escolhe por você: diga qual protocolo quer usar.',
  // Positions answers.
  'nothing': 'nada',
  'LTV {0} (max LTV {1}, liquidation LTV {2})': 'LTV {0} (LTV máximo {1}, LTV de liquidação {2})',
  'LTV {0}': 'LTV {0}',
  'Kamino Lend obligation {0}: supplied {1}; borrowed {2}; {3}': 'Obrigação do Kamino Lend {0}: depositado {1}; tomado emprestado {2}; {3}',
  'shown read-only (FloFi does not manage this obligation)': 'mostrada só para leitura (a FloFi não gerencia esta obrigação)',
  'slot {0}': 'slot {0}',
  'debt ratio {0} (max LTV {1}, liquidation threshold {2})': 'razão de dívida {0} (LTV máximo {1}, limite de liquidação {2})',
  'debt ratio {0}': 'razão de dívida {0}',
  '{0} position {1}: collateral {2}; debt {3}; {4}': '{0} posição {1}: garantia {2}; dívida {3}; {4}',
  '{0}: {1} (no debt and no risk metric: Earn is never collateral)': '{0}: {1} (sem dívida e sem métrica de risco: o Earn nunca é garantia)',
  '{0}: position {1} is not shown ({2}).': '{0}: a posição {1} não é mostrada ({2}).',
  '{0}: partial or unavailable ({1}).': '{0}: parcial ou indisponível ({1}).',
  'Your lending positions on Solana (connected wallet):': 'Suas posições de empréstimo na Solana (carteira conectada):',
  'No Kamino Lend or Jupiter Lend positions were found for your connected Solana wallet.': 'Nenhuma posição no Kamino Lend ou no Jupiter Lend foi encontrada para a sua carteira Solana conectada.',
  'No Kamino Lend or Jupiter Lend positions were found where FloFi could read; coverage is partial:':
    'Nenhuma posição no Kamino Lend ou no Jupiter Lend foi encontrada onde a FloFi conseguiu ler; a cobertura é parcial:',
  'MOCKED data (loopback harness), not a mainnet read.': 'Dados MOCKED (harness local), não uma leitura da mainnet.',
  'Risk is shown in each protocol\'s own terms; FloFi shows no Aave-style health factor for them.':
    'O risco aparece nos termos de cada protocolo; a FloFi não mostra um fator de saúde no estilo da Aave para eles.',
  'FloFi cannot read Kamino Lend or Jupiter Lend data here. Open FloFi with your Solana wallet connected to see it.':
    'A FloFi não consegue ler dados do Kamino Lend ou do Jupiter Lend aqui. Abra a FloFi com a sua carteira Solana conectada para ver.',
  'Connect your Solana wallet to read your Kamino Lend and Jupiter Lend positions.': 'Conecte sua carteira Solana para ler suas posições no Kamino Lend e no Jupiter Lend.',
  // Comparison reason and notice tables.
  'market unavailable': 'mercado indisponível',
  'does not take this operation': 'não aceita esta operação',
  'not read from the chain': 'não lido da rede',
  'data too old to rank': 'dados antigos demais para ordenar',
  'a Borrow vault collateral deposit: it backs a loan and earns no supply rate there': 'um depósito de garantia em cofre de empréstimo: garante um empréstimo e não rende taxa de depósito ali',
  'rate unavailable': 'taxa indisponível',
  'protocol cap reached': 'limite do protocolo atingido',
  'not enough available liquidity': 'liquidez disponível insuficiente',
  'Kamino Lend: only Main Market obligations FloFi can manage were searched; other obligations may exist.':
    'Kamino Lend: só foram buscadas obrigações do Main Market que a FloFi pode gerenciar; podem existir outras.',
  'Jupiter Lend: vault positions could not be searched here; Earn deposits are shown.': 'Jupiter Lend: as posições em cofre não puderam ser buscadas aqui; os depósitos no Earn são mostrados.',
  // Requests FloFi does not offer.
  'FloFi does not offer leveraged lending, Multiply or loops on Kamino Lend or Jupiter Lend. You can Supply, Borrow, Repay and Withdraw as separate steps you review.':
    'A FloFi não oferece empréstimo alavancado, Multiply nem loops no Kamino Lend ou no Jupiter Lend. Você pode depositar, tomar emprestado, pagar e retirar como passos separados que você revisa.',
  'FloFi does not move or refinance a position between lending protocols. You can repay and withdraw on one protocol, then supply and borrow on the other, each as its own reviewed step.':
    'A FloFi não move nem refinancia uma posição entre protocolos de empréstimo. Você pode pagar e retirar em um protocolo e depois depositar e tomar emprestado no outro, cada um como um passo revisado.',
  'Lending on Kamino Lend and Jupiter Lend is not automated in FloFi. You can Supply, Borrow, Repay or Withdraw now, reviewed and signed by your wallet.':
    'Empréstimos no Kamino Lend e no Jupiter Lend não são automatizados na FloFi. Você pode depositar, tomar emprestado, pagar ou retirar agora, com revisão e assinatura da sua carteira.',
  // Copilot planning (domain/copilot-authoring.ts).
  'Connect your Solana wallet so FloFi can read your position, or tell me the exact amount.': 'Conecte sua carteira Solana para a FloFi ler sua posição, ou me diga o valor exato.',
  'Connect your Solana wallet so FloFi can read your positions, or name the protocol: Kamino Lend or Jupiter Lend.':
    'Conecte sua carteira Solana para a FloFi ler suas posições, ou diga o protocolo: Kamino Lend ou Jupiter Lend.',
  'Reading your Kamino Lend and Jupiter Lend positions…': 'Lendo suas posições no Kamino Lend e no Jupiter Lend…',
  'FloFi could not read your lending position here. Tell me the exact amount.': 'A FloFi não conseguiu ler sua posição de empréstimo aqui. Me diga o valor exato.',
  'FloFi could not read your lending positions here. Which protocol: Kamino Lend or Jupiter Lend?': 'A FloFi não conseguiu ler suas posições de empréstimo aqui. Qual protocolo: Kamino Lend ou Jupiter Lend?',
  'On Solana the wallet that signs owns the lending position: FloFi takes no beneficiary for Kamino Lend or Jupiter Lend.':
    'Na Solana, a carteira que assina é a dona da posição de empréstimo: a FloFi não aceita beneficiário no Kamino Lend nem no Jupiter Lend.',
  'Kamino Lend and Jupiter Lend run on Solana mainnet-beta only (real funds); FloFi offers no test network for them.':
    'O Kamino Lend e o Jupiter Lend rodam só na Solana mainnet-beta (fundos reais); a FloFi não oferece rede de teste para eles.',
  'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3.': 'O Kamino Lend e o Jupiter Lend estão só na Solana. Na {0}, a FloFi faz empréstimos pela Aave V3.',
  'Aave V3 is not on Solana in FloFi. On Solana you can lend with Kamino Lend or Jupiter Lend; Aave V3 is on Ethereum, Base and Arbitrum One.':
    'A Aave V3 não está na Solana na FloFi. Na Solana você pode usar o Kamino Lend ou o Jupiter Lend; a Aave V3 está na Ethereum, na Base e na Arbitrum One.',
  'You named Kamino Lend and Jupiter Lend. Which one should this {0} use? FloFi does not choose for you.':
    'Você citou o Kamino Lend e o Jupiter Lend. Qual deles este {0} deve usar? A FloFi não escolhe por você.',
  '{0} is not offered for Kamino Lend or Jupiter Lend in FloFi. On Solana they lend SOL, USDC and USDT.':
    '{0} não é oferecido no Kamino Lend nem no Jupiter Lend na FloFi. Na Solana eles operam SOL, USDC e USDT.',
  'Using your existing SOL collateral position: {0} ({1}), the only one FloFi found.': 'Usando sua posição existente com garantia em SOL: {0} ({1}), a única que a FloFi encontrou.',
  'You have SOL collateral on more than one position. Which one should this borrow use?': 'Você tem garantia em SOL em mais de uma posição. Qual delas este empréstimo deve usar?',
  'FloFi found no Kamino Lend or Jupiter Lend debt to repay in your connected Solana wallet.': 'A FloFi não encontrou dívida no Kamino Lend nem no Jupiter Lend para pagar na sua carteira Solana conectada.',
  'FloFi found no Kamino Lend or Jupiter Lend deposit to withdraw in your connected Solana wallet.': 'A FloFi não encontrou depósito no Kamino Lend nem no Jupiter Lend para retirar na sua carteira Solana conectada.',
  'Which lending protocol on Solana: Kamino Lend or Jupiter Lend? FloFi does not choose for you; ask me to compare their rates first if you like.':
    'Qual protocolo de empréstimo na Solana: Kamino Lend ou Jupiter Lend? A FloFi não escolhe por você; se quiser, peça antes para eu comparar as taxas.',
  '{0} does not {1} {2} in FloFi. It offers {3} for this; Kamino Lend lends SOL, USDC and USDT.': 'O {0} não faz {1} de {2} na FloFi. Ele oferece {3} para isso; o Kamino Lend opera SOL, USDC e USDT.',
  'FloFi found no {0} debt to repay in your connected Solana wallet.': 'A FloFi não encontrou dívida no {0} para pagar na sua carteira Solana conectada.',
  'FloFi found no {0} deposit to withdraw in your connected Solana wallet.': 'A FloFi não encontrou depósito no {0} para retirar na sua carteira Solana conectada.',
  'You have more than one {0} debt. Which one?': 'Você tem mais de uma dívida no {0}. Qual delas?',
  'You have more than one {0} deposit. Which one?': 'Você tem mais de um depósito no {0}. Qual deles?',
  'Which asset should this {0} on {1} use?': 'Qual ativo este {0} na {1} deve usar?',
  'That market does not {0} {1} on {2}.': 'Esse mercado não faz {0} de {1} na {2}.',
  'A Jupiter Lend Earn deposit is never collateral. To borrow against SOL on Jupiter Lend, supply it to a Borrow vault (SOL/USDC or SOL/USDT).':
    'Um depósito no Jupiter Lend Earn nunca é garantia. Para pegar emprestado contra SOL no Jupiter Lend, deposite em um cofre de empréstimo (SOL/USDC ou SOL/USDT).',
  'How much {0} should this {1} on {2} use?': 'Quanto {0} este {1} na {2} deve usar?',
  '{0} on Solana: {1}.': '{0} na Solana: {1}.',
  'Repay all: FloFi read a debt of {0} {1}; you authorize at most {2} {1} (room for interest until it lands). Whether any debt is left is reported after it lands.':
    'Pagar tudo: a FloFi leu uma dívida de {0} {1}; você autoriza no máximo {2} {1} (margem para os juros até a confirmação). Se ainda restar dívida, isso é informado depois da confirmação.',
  'Withdraw all: expected {0} {1}, your whole deposit as read; it runs only when the position has no debt.':
    'Retirar tudo: esperado {0} {1}, todo o seu depósito como lido; só é executado quando a posição não tem dívida.',
  'Half of the {0} {1} FloFi read, rounded down: {2} {1}.': 'Metade dos {0} {1} que a FloFi leu, arredondada para baixo: {2} {1}.',
  'A Jupiter Lend Earn deposit earns yield and is never collateral for a loan.': 'Um depósito no Jupiter Lend Earn rende e nunca é garantia de empréstimo.',
  'Position: your connected Solana wallet\'s single position in this market, bound at Review.': 'Posição: a única posição da sua carteira Solana conectada neste mercado, vinculada na revisão.',
  'Jupiter Lend Earn only takes deposits and withdrawals; borrowing on Jupiter Lend uses a Borrow vault (SOL/USDC or SOL/USDT).':
    'O Jupiter Lend Earn só aceita depósitos e retiradas; empréstimos no Jupiter Lend usam um cofre de empréstimo (SOL/USDC ou SOL/USDT).',
  '{0} has more than one market for {1} {2}. Which one? (A Jupiter Lend Earn deposit is never collateral.)':
    'O {0} tem mais de um mercado para {1} de {2}. Qual deles? (Um depósito no Jupiter Lend Earn nunca é garantia.)',
  'Kamino Lend and Jupiter Lend are on Solana only; on Ethereum, Base and Arbitrum One FloFi lends through Aave V3.':
    'O Kamino Lend e o Jupiter Lend estão só na Solana; na Ethereum, na Base e na Arbitrum One a FloFi faz empréstimos pela Aave V3.',
  '{0} read at {1}.': '{0} lida em {1}.',
  '{0} owed on {1} ({2})': '{0} devidos em {1} ({2})',
  '{0} supplied on {1} ({2})': '{0} depositados em {1} ({2})',
  // Goals that name Kamino Lend / Jupiter Lend (domain/copilot-conversation.ts `solanaLendingGoal`).
  'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3; to use {1}, supply on Solana (bridge there first if your funds are elsewhere).':
    'O Kamino Lend e o Jupiter Lend estão só na Solana. Na {0}, a FloFi faz empréstimos pela Aave V3; para usar o {1}, faça o depósito na Solana (com uma bridge antes, se os seus fundos estiverem em outra rede).',
  'You named Kamino Lend and Jupiter Lend. Name one protocol for this supply; FloFi does not choose for you (ask me to compare their rates first if you like).':
    'Você citou o Kamino Lend e o Jupiter Lend. Diga um protocolo para este depósito; a FloFi não escolhe por você (se quiser, peça antes que eu compare as taxas).',
  // A chat channel never reads positions (domain/solana-lending-copilot.ts, domain/copilot-authoring.ts).
  'FloFi does not read your Kamino Lend or Jupiter Lend positions in this chat. See them in Portfolio → DeFi positions, or in FloFi\'s web chat with your Solana wallet connected.':
    'A FloFi não lê suas posições no Kamino Lend ou no Jupiter Lend neste chat. Veja-as em Portfólio → Posições DeFi, ou no chat web da FloFi com a sua carteira Solana conectada.',
  'This chat does not read your lending positions (see them in Portfolio → DeFi positions). Tell me the exact amount.':
    'Este chat não lê suas posições de empréstimo (veja-as em Portfólio → Posições DeFi). Me diga o valor exato.',
  'This chat does not read your lending positions (see them in Portfolio → DeFi positions). Which protocol: Kamino Lend or Jupiter Lend?':
    'Este chat não lê suas posições de empréstimo (veja-as em Portfólio → Posições DeFi). Qual protocolo: Kamino Lend ou Jupiter Lend?',
  // A read that was made and failed keeps its closed code.
  'FloFi could not read your Kamino Lend and Jupiter Lend positions just now ({0}). Nothing is estimated; try again in a moment, or see them in Portfolio → DeFi positions.':
    'A FloFi não conseguiu ler agora suas posições no Kamino Lend e no Jupiter Lend ({0}). Nada é estimado; tente de novo em instantes, ou veja-as em Portfólio → Posições DeFi.',
  'FloFi could not read Kamino Lend and Jupiter Lend market data just now ({0}). Nothing is estimated; try again in a moment.':
    'A FloFi não conseguiu ler agora os dados de mercado do Kamino Lend e do Jupiter Lend ({0}). Nada é estimado; tente de novo em instantes.',
  // An edit of a "repay all" / "withdraw all" step keeps it whole (domain/copilot-authoring.ts).
  'Still repay all: you authorize at most {0} {1}. Whether any debt is left is reported after it lands. Say "exactly" for an exact amount instead.':
    'Continua pagando tudo: você autoriza no máximo {0} {1}. Se ainda restar dívida, isso é informado depois da confirmação. Diga "exatamente" para um valor exato.',
  'Still withdraw all: expected {0} {1}; it runs only when the position has no debt. Say "exactly" for an exact amount instead.':
    'Continua retirando tudo: esperado {0} {1}; só é executado quando a posição não tem dívida. Diga "exatamente" para um valor exato.',
  // Comparisons: a named protocol first, Aave named (domain/solana-lending-copilot.ts).
  'Listed with {0} first, as you named it; each number is its overall rank by the base rate.':
    'O {0} aparece primeiro, como você pediu; cada número é a posição geral pela taxa base.',
  'This comparison is of Solana only. Aave V3 lends on Ethereum, Base and Arbitrum One: ask for the USDC rate on Aave to see it.':
    'Esta comparação é só da Solana. A Aave V3 empresta na Ethereum, na Base e na Arbitrum One: pergunte a taxa de USDC na Aave para ver.',
  // Closed SOLANA_LENDING_* codes of the chat grammar and the Copilot plan (domain/solana-lending-copilot.ts `solanaLendingCodeText`).
  'That protocol has more than one market for this asset. Name the market: its id (for example jupiter-lend-earn-sol), a Jupiter Lend vault (vault SOL/USDC or vault SOL/USDT) or Earn.':
    'Esse protocolo tem mais de um mercado para este ativo. Diga o mercado: o id dele (por exemplo jupiter-lend-earn-sol), um cofre do Jupiter Lend (cofre SOL/USDC ou cofre SOL/USDT) ou Earn.',
  'That protocol does not take this asset for this operation in FloFi. Kamino Lend lends SOL, USDC and USDT; Jupiter Lend Earn takes SOL, USDC and USDT, and its Borrow vaults take SOL collateral and lend USDC or USDT.':
    'Esse protocolo não aceita este ativo para esta operação na FloFi. O Kamino Lend opera SOL, USDC e USDT; o Jupiter Lend Earn aceita SOL, USDC e USDT, e os cofres de empréstimo do Jupiter Lend recebem garantia em SOL e emprestam USDC ou USDT.',
  'That market is not one of the protocol you named, or it does not take this operation.': 'Esse mercado não é do protocolo que você citou, ou não aceita esta operação.',
  'That market does not take the asset you named for this operation.': 'Esse mercado não aceita o ativo que você citou para esta operação.',
  'That market does not take this operation.': 'Esse mercado não aceita esta operação.',
  'A Jupiter Lend Earn deposit is never collateral. To use SOL as collateral on Jupiter Lend, supply it to a Borrow vault (SOL/USDC or SOL/USDT); a Kamino Lend deposit can back a Kamino Lend loan.':
    'Um depósito no Jupiter Lend Earn nunca é garantia. Para usar SOL como garantia no Jupiter Lend, deposite em um cofre de empréstimo (SOL/USDC ou SOL/USDT); um depósito no Kamino Lend pode garantir um empréstimo no Kamino Lend.',
  '"All" is only for a Repay or a Withdraw. A Supply or a Borrow takes an exact amount.': '"Tudo" vale só para um pagamento ou uma retirada. Um depósito ou um empréstimo precisa de um valor exato.',
  '"Repay all" takes "at most <amount>" (the most your wallet spends); "withdraw all" takes "expected <amount>".':
    '"Pagar tudo" precisa de "no máximo <valor>" (o máximo que a sua carteira gasta); "retirar tudo" precisa de "esperado <valor>".',
  '"At most" and "expected" go only with "all". For an exact amount, write the amount alone.': '"No máximo" e "esperado" só valem com "tudo". Para um valor exato, escreva só o valor.',
  '"As collateral" goes only with a Supply or a Withdraw.': '"Como garantia" só vale com um depósito ou uma retirada.',
  'The amount is not a valid positive token amount.': 'O valor não é uma quantia positiva válida do token.',
  'The amount has more decimal places than the token supports.': 'O valor tem mais casas decimais do que o token aceita.',
  'Half of that position rounds down to nothing: it is too small to split. Tell me the exact amount, or ask for all of it.':
    'A metade dessa posição arredonda para zero: ela é pequena demais para dividir. Me diga o valor exato, ou peça tudo.',
  'That position is not a valid Solana address.': 'Essa posição não é um endereço Solana válido.',
  'A Jupiter Lend Earn deposit has no position to name; leave the position out.': 'Um depósito no Jupiter Lend Earn não tem posição para indicar; deixe a posição de fora.',
  'A Kamino Lend or Jupiter Lend step takes no recipient, fee tier, second amount or price range: the wallet that signs owns the position.':
    'Um passo no Kamino Lend ou no Jupiter Lend não aceita destinatário, faixa de taxa, segundo valor nem faixa de preço: a carteira que assina é a dona da posição.',
  'FloFi could not prepare this Kamino Lend or Jupiter Lend step from those values.': 'A FloFi não conseguiu preparar este passo no Kamino Lend ou no Jupiter Lend com esses valores.',
  'FloFi could not read that Kamino Lend or Jupiter Lend step.': 'A FloFi não conseguiu ler esse passo no Kamino Lend ou no Jupiter Lend.',
  // Copilot planning: agent rollout, half/all with an amount, an edit's asset, a repay-all ceiling (domain/copilot-authoring.ts).
  '{0} is not offered in FloFi\'s chat yet. You can still use it from its card on the Canvas.': 'O {0} ainda não é oferecido no chat da FloFi. Você ainda pode usá-lo pelo cartão dele no Canvas.',
  'Kamino Lend and Jupiter Lend are not offered in FloFi\'s chat yet. You can still use them from their cards on the Canvas.':
    'O Kamino Lend e o Jupiter Lend ainda não são oferecidos no chat da FloFi. Você ainda pode usá-los pelos cartões deles no Canvas.',
  'You wrote half and also an amount ({0}). Which one should this {1} use?': 'Você escreveu metade e também um valor ({0}). Qual deles este {1} deve usar?',
  'You wrote all and also an amount ({0}). Which one should this {1} use?': 'Você escreveu tudo e também um valor ({0}). Qual deles este {1} deve usar?',
  'Half of what FloFi reads in the position': 'Metade do que a FloFi ler na posição',
  'All of what FloFi reads in the position': 'Tudo o que a FloFi ler na posição',
  'Exact amount: {0}': 'Valor exato: {0}',
  'Its cap is the amount you borrow: a borrow delivers exactly that amount to your wallet.': 'O limite é o valor que você toma emprestado: um empréstimo entrega exatamente esse valor na sua carteira.',
  'Which asset should this {0} use: {1}?': 'Qual ativo este {0} deve usar: {1}?',
  '{0} is the protocol you named earlier in this conversation.': '{0} é o protocolo que você indicou antes nesta conversa.',
  '{0} is the protocol offered in the message before yours.': '{0} é o protocolo oferecido na mensagem anterior à sua.',
  '{0} keeps its own protocol and market. Name the one you want (for example "on Jupiter Lend" or "the SOL/USDT vault"), or add a new step.':
    '{0} mantém o próprio protocolo e mercado. Diga qual você quer (por exemplo "no Jupiter Lend" ou "o cofre SOL/USDT"), ou adicione um novo passo.',
  'This ceiling is below what a repay all needs: FloFi read a debt of {0} {1}, which needs at least {2} {1} (the debt plus room for interest). Review refuses a lower ceiling; FloFi proposes {3} {1}.':
    'Este teto está abaixo do que um pagar tudo precisa: a FloFi leu uma dívida de {0} {1}, que precisa de pelo menos {2} {1} (a dívida mais margem para os juros). A revisão recusa um teto menor; a FloFi propõe {3} {1}.',
});
