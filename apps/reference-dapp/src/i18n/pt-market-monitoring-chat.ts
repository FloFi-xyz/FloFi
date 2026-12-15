// SPDX-License-Identifier: AGPL-3.0-only
/** CG-008: Portuguese for Market Monitoring in the chat (domain/market-monitoring-chat.ts), new keys only. */
export const portugueseMarketMonitoringChat: Readonly<Record<string, string>> = Object.freeze({
  'Name one token by its exact address and network so FloFi knows which price to monitor.':
    'Informe o endereço exato e a rede de um único token para a FloFi saber qual preço monitorar.',
  'FloFi cannot verify a swap for this exact contract and decimals in the {0} catalog. A price alert is still possible.':
    'A FloFi não consegue verificar um swap desse contrato e casas decimais no catálogo de {0}. Ainda é possível criar um alerta de preço.',
  'this token': 'esse token',
  'How should FloFi monitor {0}? Name a price condition (for example "when it reaches $0.05" or "when it drops 10% from its current price"), or a schedule for a price report (for example "every day at 9:00" or "every Monday at 18:00").':
    'Como a FloFi deve monitorar {0}? Diga uma condição de preço (por exemplo "quando atingir $0,05" ou "quando cair 10% do preço atual") ou uma agenda para um relatório de preço (por exemplo "todo dia às 9h" ou "toda segunda às 18h").',
  'At what time should FloFi report {0}\'s price (for example "9:00")?': 'Em que horário a FloFi deve informar o preço de {0} (por exemplo "9h")?',
  'At what USD price, and in which direction (above or below), should FloFi notify you about {0}?':
    'Em qual preço em USD, e em qual direção (acima ou abaixo), a FloFi deve avisar você sobre {0}?',
  'From which price should the percentage be measured: a USD price you state (for example "from $0.04"), or {0}\'s current reference price ("from its current price")?':
    'A partir de qual preço a porcentagem deve ser medida: um preço em USD que você informa (por exemplo "de $0,04") ou o preço de referência atual de {0} ("do preço atual")?',
  'How much should the prepared swap use? Name the amount, for example "10 USDC" to buy {0}, or "sell 1000" to sell it.':
    'Quanto o swap preparado deve usar? Diga o valor, por exemplo "10 USDC" para comprar {0} ou "vender 1000" para vendê-lo.',
  'A scheduled price report only says what FloFi observed; it never prepares a trade. To prepare a swap, name a price condition instead (for example "when it reaches $0.05, prepare a swap of 10 USDC into it").':
    'Um relatório de preço agendado só informa o que a FloFi observou; ele nunca prepara uma operação. Para preparar um swap, diga uma condição de preço (por exemplo "quando atingir $0,05, prepare um swap de 10 USDC para ele").',
  'More than one listed token is called {0}, and FloFi never picks one by its symbol:': 'Mais de um token da lista se chama {0}, e a FloFi nunca escolhe um pelo símbolo:',
  'Which one should FloFi monitor? Say its position ("the 2nd") or paste its mint address.': 'Qual deles a FloFi deve monitorar? Diga a posição ("o 2º") ou cole o endereço do mint.',
  'CoinGecko does not state the decimals of mint {0}, so FloFi cannot monitor it by its exact identity.':
    'A CoinGecko não informa as casas decimais do mint {0}, então a FloFi não consegue monitorá-lo pela identidade exata.',
  'CoinGecko states no current price for {0}. Name the USD price to measure from, and FloFi will propose it.':
    'A CoinGecko não informa um preço atual para {0}. Diga o preço em USD a partir do qual medir, e a FloFi vai propor.',
  'Token: {0} · mint {1} (Solana).': 'Token: {0} · mint {1} (Solana).',
  '{0} price report': 'Relatório de preço {0}',
  '{0} price alert': 'Alerta de preço {0}',
  'FloFi will report {0}\'s CoinGecko reference price every day at {1} ({2}).': 'A FloFi vai informar o preço de referência da CoinGecko de {0} todo dia às {1} ({2}).',
  'FloFi will report {0}\'s CoinGecko reference price every week on {1} at {2} ({3}).': 'A FloFi vai informar o preço de referência da CoinGecko de {0} toda semana, {1}, às {2} ({3}).',
  '{0} is at {1} now. Should FloFi notify you when it rises above or falls below that price?':
    '{0} está em {1} agora. A FloFi deve avisar você quando ele subir acima ou cair abaixo desse preço?',
  'when it falls {0}% from ${1}': 'quando ele cair {0}% a partir de ${1}',
  'when it rises {0}% from ${1}': 'quando ele subir {0}% a partir de ${1}',
  'when it rises above ${0}': 'quando ele subir acima de ${0}',
  'when it falls below ${0}': 'quando ele cair abaixo de ${0}',
  'FloFi will check {0}\'s CoinGecko reference price every {1} minutes and notify you {2}.':
    'A FloFi vai verificar o preço de referência da CoinGecko de {0} a cada {1} minutos e avisar você {2}.',
  'Now: {0} (CoinGecko reference price, retrieved {1}).': 'Agora: {0} (preço de referência da CoinGecko, obtido em {1}).',
  '"Reaches" is read from the current price: the alert fires when the price crosses that value.':
    '"Atingir" é lido a partir do preço atual: o alerta dispara quando o preço cruza esse valor.',
  'When it is met, FloFi prepares a Jupiter swap of {0} USDC into {1} on Solana, with a fresh quote and simulation, for you to review and sign.':
    'Quando a condição for atendida, a FloFi prepara um swap na Jupiter de {0} USDC para {1} na Solana, com nova cotação e simulação, para você revisar e assinar.',
  'When it is met, FloFi prepares a Jupiter swap of {0} {1} into USDC on Solana, with a fresh quote and simulation, for you to review and sign.':
    'Quando a condição for atendida, a FloFi prepara um swap na Jupiter de {0} {1} para USDC na Solana, com nova cotação e simulação, para você revisar e assinar.',
  'FloFi could not prepare this monitoring ({0}).': 'A FloFi não conseguiu preparar este monitoramento ({0}).',
  'Checked periodically, not in real time. CoinGecko\'s reference price is never a quote. Create the automation below to start receiving notifications.':
    'Verificado periodicamente, não em tempo real. O preço de referência da CoinGecko nunca é uma cotação. Crie a automação abaixo para começar a receber notificações.',
  'Checked periodically, not in real time. A missing, stale or rate-limited price changes nothing and never prepares a swap.':
    'Verificado periodicamente, não em tempo real. Um preço ausente, desatualizado ou limitado pela CoinGecko não muda nada e nunca prepara um swap.',
  'Nothing is authorized, spent or sent: CoinGecko\'s reference price is never a quote, and any swap needs your review and your wallet\'s signature. Create the automation below to start.':
    'Nada é autorizado, gasto ou enviado: o preço de referência da CoinGecko nunca é uma cotação, e qualquer swap precisa da sua revisão e da assinatura da sua carteira. Crie a automação abaixo para começar.',
});
