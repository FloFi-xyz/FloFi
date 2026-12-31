// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: Meteora DLMM on Solana (`components/solana-liquidity-panel.tsx`, `components/dashboard/defi-positions.tsx`) and the Guardian that sends the collected fees to
 * Arbitrum as ETH. What a preparation of it says is with the others (`pt-guardian-prepare.ts`). New keys only.
 */
export const portugueseYieldAutomation: Readonly<Record<string, string>> = Object.freeze({
  'Collect and send to Arbitrum as ETH': 'Coletar e enviar à Arbitrum como ETH',
  'collect the fees and send them to Arbitrum as ETH': 'coletar as taxas e enviar para a Arbitrum como ETH',
  'Each time, you sign the collection on Solana and then one bridge for each token it paid. The ETH goes to the Ethereum wallet you connect. FloFi never signs for you, and nothing moves until you do.': 'A cada vez, você assina a coleta na Solana e depois uma ponte para cada token que ela pagou. O ETH vai para a carteira Ethereum que você conectar. O FloFi nunca assina por você, e nada se move até você assinar.',
  // The panel of a position
  'Meteora DLMM · SOL / USDC · base fee 0.20% · up to 70 prices per position. SOL goes to prices above the current one and USDC to prices at or below it.': 'Meteora DLMM · SOL / USDC · taxa base de 0,20% · até 70 preços por posição. O SOL fica nos preços acima do atual, e o USDC no atual e nos preços abaixo dele.',
  'Use the widest range around the current pool price': 'Usar a faixa mais larga em torno do preço atual da pool',
  'USDC per SOL (bin': 'USDC por SOL (bin',
  'Concentrated liquidity on Solana Mainnet via Meteora DLMM: up to': 'Liquidez concentrada na Solana Mainnet via Meteora DLMM: até',
  'Meteora DLMM · program': 'Meteora DLMM · programa',
  '; the program enforces no minimum, and the mix of the two tokens can change until it lands': '; o programa não impõe um mínimo, e a proporção entre os dois tokens pode mudar até a confirmação',
  'the program enforces no minimum': 'o programa não impõe um mínimo',
  'your wallet, then a one-time position-account key created in this browser (': 'sua carteira e depois uma chave de uso único da conta da posição, criada neste navegador (',
  'Your wallet needs more SOL: the amount, the refundable rent of the position account and the network fee.': 'Sua carteira precisa de mais SOL: o valor, o aluguel reembolsável da conta da posição e a taxa de rede.',
  'This amount is too small to spread over the prices of this range. Increase it or choose a narrower range.': 'Este valor é pequeno demais para distribuir pelos preços desta faixa. Aumente o valor ou escolha uma faixa mais estreita.',
  'The price moved past your slippage limit. Simulate again.': 'O preço passou do seu limite de slippage. Simule de novo.',
  'Meteora is not enabled on this FloFi yet. Nothing was simulated.': 'A Meteora ainda não está habilitada neste FloFi. Nada foi simulado.',
  'Meteora has paused this pool. Nothing was simulated.': 'A Meteora pausou esta pool. Nada foi simulado.',
  'The Meteora pool does not match the verified profile. Nothing was simulated.': 'A pool da Meteora não corresponde ao perfil verificado. Nada foi simulado.',
  'This Meteora pool now pays rewards, which FloFi does not claim yet. Nothing was simulated.': 'Esta pool da Meteora agora paga recompensas, que o FloFi ainda não resgata. Nada foi simulado.',
  'This range includes prices nobody has opened on the pool yet. Choose a range closer to the price.': 'Esta faixa inclui preços que ninguém abriu na pool ainda. Escolha uma faixa mais perto do preço.',
  'The liquidity of this position is locked for now.': 'A liquidez desta posição está bloqueada por enquanto.',
  // The portfolio
  'These actions prepare the workflow only. You review it and confirm in your wallet; nothing is executed here. Closing a Meteora position refunds its account rent.': 'Estas ações só preparam o fluxo. Você revisa e confirma na sua carteira; nada é executado aqui. Fechar uma posição da Meteora devolve o aluguel da conta dela.',
  'This position covers more prices than FloFi manages in one transaction. You can manage it on Meteora.': 'Esta posição cobre mais preços do que o FloFi gerencia em uma transação. Você pode gerenciá-la na Meteora.',
  'Another address operates this position or receives its fees, so FloFi does not manage it.': 'Outro endereço opera esta posição ou recebe as taxas dela, então o FloFi não a gerencia.',
  'The liquidity of this position is locked for now, so FloFi prepares no action for it.': 'A liquidez desta posição está bloqueada por enquanto, então o FloFi não prepara nenhuma ação para ela.',
  'Of Meteora, FloFi reads your positions in the SOL/USDC pool it works with, and no other pool.': 'Da Meteora, o FloFi lê as suas posições na pool SOL/USDC com que ele trabalha, e em nenhuma outra.',
  // What can be claimed, protocol by protocol (`domain/claim-capabilities.ts`)
  'Interest grows inside the balance. There is nothing to claim.': 'Os juros crescem dentro do saldo. Não há nada para resgatar.',
  'FloFi shows a reward when the protocol owes one and does not claim it: no program was paying when this was checked.': 'O FloFi mostra uma recompensa quando o protocolo deve uma, e não a resgata: nenhum programa pagava quando isto foi verificado.',
  'Rewards are paid inside the deposit. There is nothing to claim.': 'As recompensas são pagas dentro do depósito. Não há nada para resgatar.',
  'FloFi shows it and does not collect it. Collect it on the protocol.': 'O FloFi mostra e não coleta. Colete no protocolo.', 'This pool pays trading fees and no reward.': 'Esta pool paga taxas de negociação e nenhuma recompensa.',
  // A Guardian asked for with the deposit it would watch (KAN-159)
  'Create the Guardian you asked for': 'Criar o Guardian que você pediu', 'Its condition is chosen on the card': 'A condição é escolhida no cartão', 'Checked every {0}': 'Verificado a cada {0}',
  'The Guardian is not created yet: the position it would watch does not exist. FloFi keeps what you asked for:': 'O Guardian ainda não foi criado: a posição que ele acompanharia não existe. O FloFi guarda o que você pediu:',
  'When the deposit completes, FloFi offers it here. It starts only after you check it and press Create.': 'Quando o depósito for concluído, o FloFi o oferece aqui. Ele só começa depois que você conferir e apertar Criar.',
  'The Guardian is not created yet: the position it would watch does not exist. After the deposit completes, ask for it again.': 'O Guardian ainda não foi criado: a posição que ele acompanharia não existe. Depois que o depósito for concluído, peça de novo.',
  'The position exists now. The Guardian you asked for is not created yet. Check it on its card and create it, or leave it.': 'A posição já existe. O Guardian que você pediu ainda não foi criado. Confira no cartão e crie, ou deixe como está.',
  // The apps connected by MCP
  'Connected apps': 'Aplicativos conectados', 'No app is connected now.': 'Nenhum aplicativo está conectado agora.', 'connected {0}': 'conectado em {0}',
  'plans and simulates': 'planeja e simula', 'asks for your approval': 'pede a sua aprovação', 'reads linked wallets': 'lê as carteiras associadas',
  Bin: 'Bin',
});
