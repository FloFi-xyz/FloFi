// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): the chat's card of past prices (`domain/price-history-text.ts`). */
export const portuguesePriceHistory: Readonly<Record<string, string>> = {
  'Beta of {0} against {1}': 'Beta de {0} em relação a {1}', 'Volatility of {0}': 'Volatilidade de {0}', 'EWMA volatility of {0}': 'Volatilidade EWMA de {0}',
  'From {0} to {1}{2}. Lowest {3} on {4}, highest {5} on {6}.': 'De {0} para {1}{2}. Mínima {3} em {4}, máxima {5} em {6}.',
  '{0} of {1} daily closes, 00:00 UTC': '{0} de {1} fechamentos diários, 00:00 UTC',
  'Each point covers the {0} days before it.': 'Cada ponto cobre os {0} dias anteriores.',
  'The history FloFi reads starts later, so {0} days are shown instead of {1}.': 'O histórico que o FloFi lê começa depois: são {0} dias em vez de {1}.',
  'No figure on {0}.': 'Sem dado em {0}.', 'One point every {0} days': 'Um ponto a cada {0} dias',
  'Worked out from the dollar price of each. It is not the price of a pool.': 'Calculado a partir do preço em dólar de cada um. Não é o preço de um pool.',
  'WETH is read at the price of ETH.': 'WETH usa o preço do ETH.',
  'FloFi has one price a day here, not hourly ones.': 'Aqui o FloFi tem um preço por dia, não por hora.', 'Source: CoinGecko': 'Fonte: CoinGecko', 'Test data': 'Dados de teste',
};
