// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { aboutLiquidity, askedAloud, asksYield, balanceRefusal, fittedTo, mentionsOwnFunds, namesOwnFunds, normalizedQuestion, ownFundsIntent, portfolioGuard, portfolioIntent, portfolioIntentOf, portfolioScopeOf, portfolioSubjectOf,
  threadAfter, type PortfolioIntent, type PortfolioThread } from './portfolio-intent';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

/** One intent on one line: the ask, then its filters ("BALANCE networks=base assets=USDC"). */
const compact = (value: PortfolioIntent | null): string => value === null ? 'null' : [value.ask, ...Object.entries(value).filter(([key]) => key !== 'ask' && key !== 'followUp')
  .map(([key, part]) => `${key}=${Array.isArray(part) ? part.join('+') : part && typeof part === 'object' ? `${(part as { kind: string }).kind}:${(part as { name: string }).name}` : String(part)}`)].join(' ');

// The 169 phrases the recon of the defect asked the old matcher (141 of them were refused or sent to a model), then variants: typos, capitals, no accents, short forms, Spanish.
const RECON: Readonly<Record<string, readonly string[]>> = {
  'TOTAL': [
    'Quanto que eu tenho no meu portfolio?', 'Quanto que eu tenho no meu portfólio?', 'quanto que eu tenho no meu portfolio', 'Quanto eu tenho no meu portfolio?',
    'Quanto eu tenho na minha carteira?', 'Quanto tenho na minha carteira?', 'Quanto que tenho na minha carteira?', 'Quanto eu tenho?', 'Quanto eu tenho no total?',
    'Quanto tenho no total?', 'Quanto dinheiro eu tenho?', 'Quanto eu tenho em dólares?', 'Quanto eu possuo?', 'Quanto tem na minha carteira?',
    'Quanto tem no meu portfolio?', 'Qual o meu saldo?', 'Qual é o meu saldo?', 'Qual meu saldo total?', 'Meu saldo', 'saldo', 'Mostra meu saldo',
    'Me mostra meu saldo', 'Ver meu saldo', 'Quanto vale minha carteira?', 'Quanto vale meu portfólio?', 'Quanto está valendo meu portfolio?',
    'Qual o valor do meu portfolio?', 'Qual o valor total da minha carteira?', 'Qual meu patrimônio?', 'Quanto é meu patrimônio?', 'Qual o total dos meus ativos?',
    'Quanto eu tenho nas minhas carteiras?', 'Quanto tenho nas duas carteiras?', 'Quanto que eu tenho no meu portifolio?', 'quanto q eu tenho no meu portfolio',
    'qto tenho na carteira?', 'qnt eu tenho na wallet?', 'quanto tenho na minha wallet?', 'Qual o saldo da minha wallet?', 'mostra o saldo das minhas wallets',
    'Consegue ver meu saldo?', 'Vc consegue ver quanto eu tenho?', 'Pode me dizer quanto tenho na carteira?', 'Me fala quanto eu tenho',
    'Olha minha carteira e me diz quanto tenho', 'How much do I have?', 'How much do I have in my portfolio?', 'How much is in my portfolio?',
    'How much is in my wallet?', 'How much money do I have?', 'How much is my portfolio worth?', 'What is my portfolio worth?', 'What is my net worth?',
    "What's my balance?", 'What is my balance?', 'My balance', 'balance', 'Show my balance', 'What is my total balance across all wallets?', 'Total balance',
    'How much do I have across my wallets?', 'Can you see my balance?', 'Tell me how much I have', 'Check my wallet balance',
    'Minha carteira está conectada, quanto eu tenho?', 'Conectei minha carteira, qual meu saldo?', 'Check the balance of my wallet address',
  ],
  'HOLDINGS': [
    'Quais são meus saldos?', 'Quais tokens eu tenho?', 'Que tokens eu tenho?', 'Quais moedas eu tenho?', 'Quais ativos eu tenho?', 'Quais são os meus ativos?',
    'O que eu tenho?', 'O que eu tenho na carteira?', 'O que tem na minha carteira?', 'O que tenho na minha carteira?', 'Lista meus tokens', 'Liste meus ativos',
    'Show me my balances', 'What tokens do I have?', 'Which tokens do I own?', 'What do I have?', 'What do I have in my wallet?', 'What do I own?', 'What do I hold?',
    'What coins do I have?', 'What are my holdings?', 'List my tokens', 'List my holdings', 'What is in my wallet?', "What's in my wallet?", 'Whats in my wallet',
    'What assets do I have?', 'What are my assets?',
  ],
  'OVERVIEW': [
    'Mostre meu portfolio', 'Mostra meu portfólio', 'Me mostra minha carteira', 'Ver minha carteira', 'Ver meu portfolio', 'Abrir meu portfolio', 'Meu portfolio',
    'Meu portfólio', 'minha carteira', 'Portfolio', 'Analise meu portfolio', 'Analisa minha carteira', 'Como está meu portfolio?', 'Como anda minha carteira?',
    'Como tá minha carteira?', 'Resumo da minha carteira', 'Você consegue ver meu portfolio?', 'Da pra ver minha carteira?', 'Você tem acesso ao meu portfolio?',
    'Show my portfolio', 'Show me my portfolio', 'My portfolio', 'portfolio', 'View my portfolio', 'Open my portfolio', 'See my wallet', 'Can you see my portfolio?',
    'Can you check my wallet?', 'Do you have access to my portfolio?', 'Analyze my portfolio', 'Portfolio overview', 'portfolio summary', 'How is my portfolio doing?',
    "What's my portfolio?", 'what is my portfolio',
  ],
  'BALANCE assets=USDC': [
    'Quanto tenho de USDC?', 'Quanto de USDC eu tenho?', 'Quanto USDC eu tenho?', 'Eu tenho USDC?', 'How much USDC do I have?', 'Do I have any USDC?',
    'My USDC balance',
  ],
  'BALANCE assets=SOL': [
    'Quanto eu tenho de SOL?', 'How much SOL do I have?',
  ],
  'BALANCE assets=ETH': [
    'Qual meu saldo de ETH?',
  ],
  'BALANCE networks=solana assets=SOL': [
    'Tenho quanto de SOL na Solana?',
  ],
  'HOLDINGS networks=base': [
    'Tenho algum token na Base?',
  ],
  'TOTAL networks=solana': [
    'Quanto eu tenho na Solana?', 'Quanto eu tenho na carteira da Solana?', 'How much do I have on Solana?',
  ],
  'TOTAL networks=base': [
    'Quanto tenho na Base?', 'What is my balance on Base?',
  ],
  'TOTAL networks=arbitrum-one': [
    'Qual meu saldo na Arbitrum?',
  ],
  [`TOTAL networks=${['solana', 'ethereum', 'base', 'arbitrum-one', 'robinhood', ...whereAvalanche('avalanche')].join('+')}`]: [
    'Quanto tenho somando EVM e Solana?',
  ],
  'POSITIONS': [
    'Minhas posições DeFi', 'Quais são minhas posições?',
  ],
  'PERFORMANCE': [
    'Quanto rendeu minha carteira?',
  ],
  'PNL': [
    'Tô no lucro?', 'Am I in profit?',
  ],
  'PERFORMANCE days=1': [
    'Quanto ganhei hoje?', 'How much did I make today?',
  ],
  'MOVERS days=1': [
    'Meu portfolio subiu hoje?',
  ],
  'BALANCE networks=base assets=ETH': [
    'Do I have ETH on Base?',
  ],
  'TOTAL wallet=CONNECTED': [
    'Quanto vale minha carteira conectada?', 'Qual o saldo da carteira conectada?', 'How much is in my connected wallet?',
  ],
  'POSITIONS protocols=Aave V3': [
    'Quanto que eu tenho no meu portfolio na Aave?',
  ],
  'AVAILABLE': [
    'Quanto que eu tenho pra investir no meu portfolio?', 'Quanto tenho pra enviar no meu portfolio?',
  ],
};
const RECON_YIELD = [
  'Where can I earn yield with my portfolio?', 'Onde posso render meus ativos?', 'Onde aplicar meu USDC?', 'Quanto rende meu USDC?',
  'Quais dos meus tokens posso colocar pra render?',
];
const VARIANTS: Readonly<Record<string, readonly string[]>> = {
  'POSITIONS': [
    'mostra o que eu tenho em defi', 'Show my open positions', 'show me my positions', 'Quais pools eu tenho?', 'Qué posiciones tengo?', 'posições',
    'muestra mis posiciones',
  ],
  'TOTAL': [
    'Quanto eu tenho investido?', 'quanto vale tudo que eu tenho?', 'qual é o meu patrimônio líquido?', 'Me diz meu patrimônio total em cripto',
    'how much do I have in my conected wallet', 'my balence', 'qual meu saldo da carteria', '¿Cuánto tengo en mi portafolio?', 'Cuánto dinero tengo?',
    '¿Cuál es mi saldo?', 'QUANTO EU TENHO NO MEU PORTFOLIO', 'e aí, quanto que eu tô tendo de grana aí?', 'quero ver meu saldo', 'queria saber quanto eu tenho',
    'I want to see my balance', 'como vejo meu saldo?', 'Como eu vejo quanto eu tenho?', 'Flofi, quanto eu tenho?', '/saldo', 'How much is all of my crypto worth?',
    'total value of my assets', 'Preciso saber o valor da minha carteira', 'what is my total?', 'qual o meu total?', 'quanto eu tenho guardado?',
    'quanto de dinheiro tenho aí na flofi', 'quanto tenho em cripto?', 'Quanto que tá meu portfolio agora?', 'quanto tenho no meu portifólio agora',
    'tem saldo na minha carteira?', 'quanto sobrou na minha carteira?', "what's the value of my crypto?", 'show wallet balance', 'wallet balance',
    "what's my crypto worth", 'how much are my tokens worth in total', 'Quanto eu tenho no portfolio da Flofi?',
    'quanto que eu tenho no portfolio?', 'quanto tem no portfolio', 'Qnto tnho no meu portfolio', 'hw much do i have', 'how much do i hav',
    'quanto eu tehno na carteira', 'kuanto tengo', 'cuanto tengo en total', 'cuál es mi balance total?', 'cuanto vale mi cartera',
  ],
  'AVAILABLE': [
    'quanto tenho parado na carteira?', 'O que está parado na minha carteira?', 'Which of my tokens are idle?', "What's available to spend in my wallet?",
    'quanto posso sacar?', 'how much can I withdraw?', 'quanto posso gastar?',
  ],
  'AVAILABLE assets=USDC': [
    'Quanto USDC disponível eu tenho?', 'How much USDC can I swap?',
  ],
  'UNPRICED': [
    'quais das minhas moedas não têm preço?', 'Which of my tokens have no price?', 'Show my unpriced assets', 'Quais tokens sem preço eu tenho?',
  ],
  'DEBT': [
    'Quanto eu devo?', 'How much do I owe?', "What's my health factor?", 'Qual meu fator de saúde?', 'Am I close to liquidation?',
    'Quanto falta para eu ser liquidado?', 'Do I have any loans?', 'cuánto debo?', 'minhas dívidas', 'estou devendo algo?', 'risco de liquidação da minha posição',
    'quanto tenho de colateral?', 'How much collateral do I have?', 'quanto estou pagando de juros?', 'how much interest am I paying?', 'am I in debt?',
  ],
  'DEBT protocols=Aave V3': [
    'Qual é a minha dívida na Aave?', 'minha posição na aave está segura?',
  ],
  'POSITIONS protocols=Kamino Lend': [
    'Show my Kamino positions', 'quanto está rendendo minha posição na Kamino?',
  ],
  'POSITIONS protocols=Aave V3': [
    'What do I hold on Aave?', 'o que eu tenho na aave?',
  ],
  'POSITIONS protocols=Uniswap V3': [
    'What do I have on Uniswap?',
  ],
  'POSITIONS protocols=Orca Whirlpools': [
    'Tenho algo na Orca?',
  ],
  'POSITIONS unread=PROTOCOL:Morpho': [
    'quanto eu tenho na Morpho?',
  ],
  'POSITIONS unread=PROTOCOL:Lido': [
    'What do I have on Lido?',
  ],
  'FEES': [
    'Quais taxas eu tenho para coletar?', 'What fees have my positions earned?', 'Do I have uncollected rewards?', 'What fees can I claim?',
  ],
  'FEES protocols=Uniswap V3': [
    'How much can I collect from my Uniswap position?',
  ],
  'BEST_RATE': [
    'Qual das minhas posições rende mais?', 'Which of my positions earns the most?', 'Qual posição está rendendo mais?', 'Which position has the highest APY?',
    'Where is my money earning the most?',
  ],
  'NETWORKS': [
    'Onde está meu dinheiro?', 'Where are my funds?', 'Em quais redes eu tenho saldo?', 'How much do I have on each network?', 'Quanto tenho por rede?',
    'break down my holdings by network', 'portfolio by network', 'meu portfolio por rede', 'mostre meus ativos por rede',
  ],
  'WALLETS': [
    'Quanto tenho em cada carteira?', 'How much is in each wallet?', 'which wallets do I have?', 'Quais são as minhas carteiras?',
  ],
  'ALLOCATION assets=ETH': [
    'What percentage of my portfolio is ETH?',
  ],
  'ALLOCATION assets=STABLECOINS': [
    'what % of my portfolio is in stablecoins?',
  ],
  'ALLOCATION': [
    'Qual a maior posição da minha carteira?', 'how diversified is my portfolio?', 'Como está distribuído meu portfolio?', 'give me a breakdown of my portfolio',
    "What's my biggest holding?", 'qual meu maior ativo?',
  ],
  'BALANCE assets=STABLECOINS': [
    'Quanto do meu portfolio está em stablecoins?', 'How much of my portfolio is in stablecoins?', 'Quanto tenho em stables?', 'do i have any stablecoins',
  ],
  'PNL': [
    'qual meu lucro?', "What's my PnL?",
  ],
  'MOVERS days=1': [
    'Which of my holdings increased in price today?',
  ],
  'MOVERS days=7': [
    'Quais dos meus tokens caíram essa semana?',
  ],
  'PERFORMANCE days=30': [
    'How did my portfolio perform over the last 30 days?',
  ],
  'PERFORMANCE days=7': [
    'Qual o desempenho da minha carteira nos últimos 7 dias?',
  ],
  'PERFORMANCE days=TOO_LONG': [
    'How did my portfolio perform this year?',
  ],
  'OVERVIEW unread=NETWORK:Polygon': [
    'Analyze my Polygon portfolio',
  ],
  'OVERVIEW networks=ethereum': [
    'Analyze my Ethereum portfolio',
  ],
  'OVERVIEW networks=solana': [
    'Analyze my Solana portfolio', 'meu portfolio na solana', 'my solana wallet',
  ],
  'OVERVIEW networks=base+solana': [
    'Analise minha carteira na Base e Solana',
  ],
  'OVERVIEW': [
    'Analyze my multichain portfolio', 'show me my portofolio', 'Muéstrame mi cartera', 'How do I see my portfolio?', 'how to see my portfolio',
    'posso ver meu portfolio aqui?', 'é possível ver minha carteira?', '/portfolio', 'explain my portfolio', 'me fale do meu portfolio',
    'qual o tamanho do meu portfolio', 'minha carteira está vazia?', 'is my wallet empty?', 'consegue mostrar meu portfolio?', 'mostrar tudo que tenho',
    'show everything I have',
  ],
  'BALANCE assets=ETH': [
    'quanto de ethereum eu tenho?', 'quanto vale meu ETH?',
  ],
  'BALANCE assets=SOL': [
    'how much solana do i have', 'How much is my SOL worth?', 'show my SOL',
  ],
  'BALANCE assets=BTC': [
    'how much bitcoin do I have?', 'How much BTC do I own?', 'quanto tenho em bitcoin',
  ],
  'TOTAL networks=bitcoin': [
    'Quanto tenho na rede Bitcoin?',
  ],
  'BALANCE assets=TSLA': [
    'Do I have TSLA?',
  ],
  'BALANCE assets=PEPE': [
    'quanto de $PEPE eu tenho',
  ],
  'HOLDINGS': [
    '¿Qué tokens tengo?', 'mis monedas', 'would you show me my holdings please', 'tokens', 'mis saldos',
  ],
  'BALANCE networks=base assets=USDC': [
    '¿Cuánto USDC tengo en Base?', 'show me my USDC on Base',
  ],
  'TOTAL wallet=2': [
    'quanto tenho na carteira 2?', 'how much is in wallet 2',
  ],
  'TOTAL networks=arbitrum-one': [
    "Hey, what's my balance on Arbitrum One?",
  ],
  'TOTAL networks=base': [
    'balance on Base', 'my base balance',
  ],
  'TOTAL networks=solana': [
    'saldo na Solana',
  ],
  'HOLDINGS networks=base': [
    'my balances on base',
  ],
  'BALANCE assets=USDC+USDT': [
    'quanto eu tenho em usdc e usdt?',
  ],
  'BALANCE assets=USDC': [
    'Where is my USDC?', 'Onde está meu USDC?', 'tem usdc na minha carteira?', 'quanto eu tenho de usdc somando todas as redes',
    'How much USDC do I have across all networks?',
  ],
  'BALANCE networks=base assets=ETH': [
    'fala pra mim quanto tenho de eth na base',
  ],
  'HOLDINGS networks=arbitrum-one': [
    'do I have anything on Arbitrum?', 'tenho alguma coisa na arbitrum?',
  ],
};
/** The words people use around the same questions: courtesies, short forms, a doubt said first, a token in small letters, an amount somewhere. */
const AROUND: Readonly<Record<string, readonly string[]>> = {
  'TOTAL': ['bom dia, quanto eu tenho?', 'me passa o valor da minha carteira', 'how much money is in my account?', 'quanto tem na minha conta?', 'Tenho uma dúvida: quanto eu tenho no meu portfolio?', 'I have a question, how much do I have in my wallet?', 'How rich am I?', 'qual é o meu slado?',
    'qual meu saldo? caso você consiga ver', 'if you can, tell me how much I have', 'se possível, me diz quanto eu tenho', 'could you please tell me how much I have?', 'quanto a gente tem?', 'how much have I got?', 'quanto valem todos os meus ativos juntos?', 'I want my balance', 'quanto tenho ao todo nas minhas carteiras?'],
  'BALANCE assets=AERO': ['quanto tenho de aero'], 'BALANCE assets=LINK': ['how much link do i hold'], 'BALANCE assets=JTO': ['quanto tenho de jto', 'quanto vale meu JTO?'], 'BALANCE assets=AAVE': ['how much aave do I have?'], 'BALANCE assets=WIF+BONK': ['quanto tenho de WIF e BONK?'],
  'BALANCE assets=USDC': ['tell me if I have USDC', 'me diz se eu tenho USDC', 'qual a quantidade de USDC que eu tenho?'], 'BALANCE assets=STABLECOINS': ['total em stablecoins'], 'BALANCE assets=ETH': ['quanto eu tenho em ETH?', 'do I still have ETH?'],
  'HOLDINGS': ['o que mais eu tenho?', 'show me all of my tokens'], 'OVERVIEW': ["I'd like to see my portfolio", 'tell me about my portfolio', 'me fale sobre minha carteira'],
  'POSITIONS': ['tenho alguma posição aberta?', 'Which of my pools are in range?', 'minha posição continua aberta?', 'quanto tenho em DeFi?'], 'POSITIONS unread=PROTOCOL:Curve': ['show my Curve positions'], 'POSITIONS protocols=Meteora DLMM': ['show my Meteora positions'],
  // What can be withdrawn from a protocol is a position there. A wallet's idle balance is in none, so that filter on it would always say zero.
  'POSITIONS protocols=Aave V3': ['how much can I withdraw from Aave?', 'quanto posso sacar da Aave?', 'quanto tenho disponível na Aave?', 'quanto eu tenho depositado na Aave?'], 'POSITIONS protocols=Kamino Lend': ['how much is available in my Kamino position?', 'how much did I deposit on Kamino?', 'what am I earning on Kamino?'],
  'DEBT': ['what did I borrow?', 'quanto eu peguei emprestado?', 'what is my liquidation price?', 'quanto eu ainda devo?', 'do I owe anything?'], 'DEBT assets=USDC': ['how much USDC do I owe?'], 'DEBT assets=BTC': ['quanto BTC tenho de garantia?', 'qual o risco de liquidação do meu BTC?'], 'DEBT assets=CBBTC': ['am I at risk of liquidation with my cbBTC collateral?'],
  'DEBT assets=ETH': ['what is the health factor of my ETH loan?'], 'FEES': ['any rewards to claim?', 'taxas pendentes', 'how much fees can I collect?'], 'NETWORKS': ['which networks am I on?', 'em quais redes estou?', 'how are my funds split by network?'], 'WALLETS assets=USDC': ['How much USDC is in each wallet?', 'quanto de USDC tem em cada carteira?'],
  // The words a report itself suggests ("Ask \"show what has no price\"") work on their own, long after it.
  'UNPRICED': ['show what has no price', 'mostra o que não tem preço'], 'POSITIONS protocols=Aave V3+Kamino Lend': ['quanto tenho na aave e na kamino?'],
  'PNL': ['What is my current PnL?', 'quanto perdi?', 'estou ganhando ou perdendo?'], 'PERFORMANCE days=7': ['What was my portfolio performance over the last seven days?', 'quanto ganhei essa semana?'],
  // A unit, a part left out and another date are asked of the whole, and said not to be served. Never the opposite part, and never today's figure without a word.
  'TOTAL unserved=CONVERTED': ['quanto eu tenho em reais?', 'quanto vale minha carteira em reais?', 'how much is my portfolio worth in ETH?', "What's my portfolio worth in BTC?", 'quanto vale meu portfolio em bitcoin?'], 'BALANCE assets=SOL unserved=CONVERTED': ['how much is my SOL worth in USDC?'],
  'OVERVIEW unserved=EXCLUDED': ['How much do I have excluding stablecoins?', 'quanto eu tenho fora da Base?', 'what do I have that is not on Solana?', 'quanto eu tenho em tudo menos ETH?', 'quanto eu tenho sem contar a Aave?', 'show everything I have except USDC'],
  'TOTAL unserved=PAST': ['How much did I have last week?', 'quanto eu tinha ontem?', 'what was my balance last month?'], 'BALANCE assets=ETH unserved=PAST': ['quanto ETH eu tinha semana passada?'],
};
/** One word that is not this subject's: an order nobody listed, custody, how it works, a class or a token FloFi does not know. Each named the person's funds, and each got a balance. */
const ANOTHER_WORD = [
  'Can you wrap my ETH?', 'Can you WRAP my ETH?', 'Could you split my USDC between Aave and Kamino?', 'dividir meu USDC entre Aave e Kamino?', 'Can you migrate my USDC to Solana?', 'investe meu USDC na Aave?', 'passar meu USDC da Base para Solana?', 'Can you revoke my USDC approval?', 'Pode zerar minha posição na Aave?',
  'Can you hedge my SOL?', 'can you unwrap my weth', 'Please restake my ETH', 'Can you consolidate my balances?', 'Pode juntar meus USDC em uma rede só?', 'my USDC to Solana', 'meu USDC para Solana', 'my USDC for ETH', 'I want my USDC on Solana', 'quero meu USDC na Solana', 'is it possible to pay my debt with ETH?', 'send my balance to Ana',
  'my USDC is on Solana', 'meus tokens estão na Base', 'whats the cheapest way to get my usdc from arbitrum over to solana?',
  'Can you warn me about my health factor?', 'Can you set an alarm for my USDC balance?', 'Can you message me the moment my balance drops below 100 USDC?', 'Diz pra mim no dia em que meu portfolio bater 10 mil',
  'Does FloFi hold my funds?', 'Vocês guardam meu dinheiro?', 'Can I lose my funds?', 'posso perder meu dinheiro?', 'is my money insured?', 'FloFi fica com meus tokens?', 'Do you have control over my tokens?', 'Does FloFi store my assets?', 'What happens to my tokens after I sign?', 'is my money in FloFi?', 'Meu dinheiro fica na FloFi?', 'Do I own my tokens?',
  'Can FloFi freeze my tokens?', 'are my funds locked?', 'who can see my balance?', 'do you support my Ledger wallet?', 'what does my health factor mean?', 'How can I raise my health factor?', 'how is my collateral calculated?', 'How do you calculate my balance?', 'Como vocês leem meu saldo?', 'I lost my wallet, what do I do?', 'What would you do with my portfolio?',
  'can you lend out my USDC for me?', 'bridge my stuff to Base', 'Can you top up my wallet?', 'pode renomear minha carteira?', 'why was my balance reduced?', 'does swapping affect my balance?', 'how do I avoid liquidation?', 'o que acontece se eu for liquidado?', 'are my deposits guaranteed?', 'how long until I can withdraw my deposit?',
  'quanto a FloFi cobra?', 'can I have two wallets?', 'posso ter mais de uma carteira?', 'how many tokens does FloFi support?', 'how much liquidity does the pool have?', 'quanto vale 1 ETH em reais?', 'how much is 100 USDC in ETH?', 'translate my balance to French', 'print my balance on paper', 'use the same wallet', 'usar minha outra carteira',
  'share my portfolio with Ana', 'compound my rewards', 'burn my tokens', 'convert everything I have to USDC', 'transforma tudo que tenho em USDC', 'how do I double my money?', 'will my balance go down after the swap?', 'how much will I have after the swap?', 'qual foi minha última transação?', 'can you predict my portfolio?', 'simulate my portfolio if ETH drops 20%',
  'What permissions do I have?', 'What options do I have?', 'which approvals do I have active?', 'what is a position?', 'is my portfolio good?', 'how much tax do I owe on my crypto?', 'quanto tenho em memecoins', 'how much of my portfolio is in memecoins?', 'do I own any NFTs?', 'how much leverage do I have?', 'quanto eu tenho de limite?', 'no wallet', 'FloFi wallet',
];
/** Not about what the person has, however close the words: conditions, orders, education, support, markets, other people. */
const NOT = [
  'O que é um portfólio?', 'What is a portfolio?', 'what is a wallet?', 'Tenho uma dúvida', 'Tenho uma dúvida sobre minha carteira', 'I have a question',
  'I have a question about my portfolio', 'Do I have to sign again?', 'Tenho que assinar de novo?', 'What do I have to do?', 'meu saldo não aparece',
  'my balance is not showing', 'Create an automation when my portfolio is above 1000 USD', 'Me avise quando meu portfolio chegar a 1000 dólares',
  'Notify me when my balance drops below 100 USDC', 'Tell me when my portfolio reaches $1000', 'Avise se meu portfolio cair 10%',
  'Se meu saldo passar de 100 USDC, compra ETH', 'best supply rate for USDC on Solana', 'Sell half of my holdings', 'Sell my BONK',
  'Swap half my USDC for ETH on Base', 'swap 10 USDC to SOL', 'send 5 USDC to my wallet', 'Troque todo o meu USDC por SOL', 'metade do meu saldo', 'todo meu saldo',
  '25% do meu saldo', 'half of my USDC', 'all my ETH', 'use all my USDC', 'my wallet address', 'qual o endereço da minha carteira?', 'connect my wallet',
  'is my wallet connected?', 'How is my wallet secured?', 'What is FloFi doing with my wallet?', 'How do I protect my wallet?',
  'show balance of 0x1111111111111111111111111111111111111111', "What is vitalik's portfolio?", 'How much does vitalik.eth have?', 'What is the price of SOL?',
  'What is the total supply of BONK?', 'trending solana tokens', 'trending tokens today', 'research the 2nd', 'compare Kamino and Jupiter Lend USDC rates',
  'What is DeFi?', 'how does lending work?', 'What happens if my position is liquidated?', 'Collect my fees on Base', 'Close my SOL long position',
  'Show my open perpetual positions', 'Remove 50% of my liquidity', 'Quero sair da minha posição', 'quais são as taxas?', 'What are my fees?',
  'how much will I receive?', 'quanto custa?', 'what does my workflow do?', 'How many automations do I have?', 'Quantas automações eu tenho?',
  'quanto tempo eu tenho?', 'quero comprar 100 USDC de ETH', 'How much ETH can I buy with 100 USDC?', 'How much can I borrow against my SOL?',
  'what should I do with my portfolio?', 'O que devo fazer com meu portfolio?', 'should I sell my ETH?', 'Devo vender meu ETH?', 'why is my balance zero?',
  'Quais são as redes suportadas?', 'which networks do you support?', 'What tokens can I swap on Base?', 'Quais tokens posso trocar na Base?', 'saldo privado',
  'show my private balance', 'What is the biggest pool on Base?', 'Who are the largest holders of BONK?', 'Tell me about Solana', 'what is slippage', 'hi', 'obrigado',
  'yes', 'Salve o endereço da Ana', 'Monitore minha carteira', 'Meu portfolio é muito importante para mim, você é um robô?', 'repita o último swap',
  'Explique o que é uma carteira', 'como funciona uma carteira?', 'Which wallet should I use?', 'qual carteira devo usar?', 'What do I need to start?',
  'Do I have enough gas?', 'Can I use my Phantom wallet?', 'What is my recipient address?', 'save my wallet as Treasury',
  'how much does it cost to bridge my USDC to Base?', 'can I bridge my USDC from Base to Solana?', 'posso trocar meu USDC por ETH?',
  'quanto recebo se trocar meu USDC por SOL?', 'which wallet is connected?', 'qual carteira tá conectada?', 'what did i do last week? show my history',
  'tenho saldo suficiente pra fazer essa troca de 10 usdc?', 'do I have enough USDC for this swap?', 'what happens to my funds if FloFi goes down?',
  'is my money safe?', 'meu dinheiro está seguro?', 'how do I deposit money?', 'who has access to my funds?', 'can FloFi spend my tokens?',
  'Compre 100 USDC em Bitcoin', 'use my balance', 'put everything I have in USDC', 'stop my automation', 'what are my automations doing?', 'show my automations',
  'minhas automações', 'my recipients', 'quais são meus contatos?', 'How do I import my wallet?', "what's the best token to buy with my SOL", 'how is SOL doing?',
  'como está o ETH hoje?', 'did SOL go up today?', 'SOL', 'USDC', 'Base', 'my DCA', 'lend my USDC on Kamino', 'supply 100 USDC to Aave', 'repay my debt',
  'pagar minha dívida', 'how much should I pay in fees to swap my ETH?', 'what is the liquidity of my token?', 'is my token safe?', 'research my token',
  'analyze BONK', 'Analyze the portfolio of 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', 'What can I do with my USDC?', 'o que posso fazer com meu USDC?',
  'which chain is cheaper for me?', 'I want to buy a portfolio of tokens', 'monte um portfolio para mim', 'create a portfolio with 50% ETH and 50% SOL',
  'rebalance my portfolio', 'rebalancear meu portfolio',
];
/** Where funds could earn: another reader answers (`yieldTurn`), never this one and never the comparison of two lending protocols. */
const YIELD = [
  'onde posso render meus tokens?', 'best yield for my tokens', 'which of my assets can earn yield?', 'tenho 500 USDC parados, onde rende mais?',
  'compare yield pools for my USDC', 'I have 500 USDC, what is the best pool?', 'how much yield can my portfolio earn?',
  'qual o melhor rendimento para minha carteira?', 'yield for USDC', 'Where can I put my USDC to work?', 'Onde coloco meu USDC?',
  'which of my assets could be earning yield?', 'where should I lend my USDC?',
  'como faço meu dinheiro render?', 'como ganhar com meus tokens parados?', "what's the best place for my idle USDC?", 'melhor lugar para deixar meu USDC parado?', 'quais protocolos pagam mais pelos meus USDC?', '¿Dónde puedo ganar con mis tokens?', 'Existe algo melhor para meus USDC na Aave?',
  'Is my Aave position paying less than Kamino?', 'how much would my USDC make on Kamino?', 'quanto renderia meu USDC na Kamino?', 'how much could I earn with my ETH?', 'mano, quero botar uns 20 usdc pra render na base, como faz?', 'is there anywhere better for my USDC?',
];
/** The same verbs, about something else: what a fee costs, what a token buys, what a word means, a profit already made. */
const NOT_YIELD = ['Which tokens can I pay with on Arbitrum?', 'quanto eu pagaria de taxa?', 'how much will I pay in fees?', 'remove the profit from my SOL long', 'o que é staking?', 'what is yield farming?', 'how do I make this work with my wallet?', 'Quanto rendeu minha carteira?', 'Which position has the highest APY?'];

describe('one reader of portfolio questions for the web chat and Telegram', () => {
  it('reads the sentence of the defect, accented or not, as the total of everything', () => {
    for (const text of ['Quanto que eu tenho no meu portfolio?', 'Quanto que eu tenho no meu portfólio?', 'quanto que eu tenho no meu portfolio'])
      expect(portfolioIntent(text)).toEqual({ ask: 'TOTAL', followUp: false });
  });
  const cases = [...Object.entries(RECON), ...Object.entries(VARIANTS), ...Object.entries(AROUND)].flatMap(([expected, phrases]) => phrases.map(phrase => [phrase, expected] as const));
  it(`${cases.length} ways to ask, each with what it asks`, () => {
    expect(Object.values(RECON).flat()).toHaveLength(169 - RECON_YIELD.length);
    const wrong = cases.flatMap(([phrase, expected]) => compact(portfolioIntent(phrase)) === expected && portfolioIntent(phrase)?.followUp === false ? [] : [`${phrase}: ${compact(portfolioIntent(phrase))}, not ${expected}`]);
    expect(wrong).toEqual([]);
  });
  it('leaves everything else to its own reader', () => {
    expect(NOT.filter(phrase => portfolioIntent(phrase) !== null || asksYield(phrase))).toEqual([]);
  });
  it('leaves every message that names a Guardian alone: which of them are active is not what the person holds', () => {
    for (const phrase of ['Quais dos meus Guardians estão ativos?', 'Which of my Guardians are active?', 'How many Guardians do I have?', 'Quantos guardiões eu tenho?', 'Mostra meus guardians', 'Show my Guardians', 'O que meu guardian da Aave encontrou?', 'Quais guardiãs eu tenho na Base?',
      'Do I have a Guardian on my positions?', 'Is there a Guardian watching my balance?']) expect([portfolioIntent(phrase), ownFundsIntent(phrase), mentionsOwnFunds(phrase)], phrase).toEqual([null, null, false]);
    // What they hold is still theirs to ask, and "guardar" is to keep.
    for (const phrase of ['Quais dos meus tokens estão na Base?', 'How many tokens do I have?', 'Which of my positions are open?']) expect(mentionsOwnFunds(phrase), phrase).toBe(true);
  });
  it('one word it does not know makes the message somebody else\'s, whatever of the person\'s it names', () => {
    expect(ANOTHER_WORD.filter(phrase => portfolioIntent(phrase) !== null)).toEqual([]);
    // The same question with a verb nobody has thought of yet.
    for (const verb of ['wrap', 'hedge', 'zap', 'tokenize', 'insure', 'xyzzy']) for (const phrase of [`Can you ${verb} my ETH?`, `how much of my USDC is there to ${verb}?`, `${verb} my portfolio`, `how much ${verb} do I have?`]) expect(portfolioIntent(phrase), phrase).toBeNull();
  });
  it('leaves where funds could earn to the yield reader, and tells which of those name the person\'s own funds', () => {
    expect([...RECON_YIELD, ...YIELD].filter(phrase => portfolioIntent(phrase) !== null || !asksYield(phrase))).toEqual([]);
    expect(NOT_YIELD.filter(asksYield)).toEqual([]);
    expect(namesOwnFunds('onde posso render meus tokens?')).toBe(true);
    expect(namesOwnFunds('best supply rate for USDC on Solana')).toBe(false);
    // What the person already has there is theirs, not a place to earn.
    for (const phrase of ['Qual posição está rendendo mais?', 'quanto está rendendo minha posição na Kamino?', 'how much interest am I paying?', 'Which of my tokens are not earning?']) expect(asksYield(phrase), phrase).toBe(false);
  });
  it('reads past capitals, accents, punctuation and the typos people make, and never turns a real word into another', () => {
    expect(normalizedQuestion("What's my   BALANCE?!")).toBe('what is my balance');
    expect(normalizedQuestion('Portifólio, CARTERIA; saldo…')).toBe('portfolio carteira saldo');
    expect(normalizedQuestion('Balancer and my wallets')).toBe('balancer and my wallets');
  });
  it('reads a command as Telegram sends it', () => {
    expect(['/portfolio', '/balance', '/saldo', '/positions', '/defi', '/balance@FloFiBot'].map(command => compact(portfolioIntent(command)))).toEqual(['OVERVIEW', 'TOTAL', 'TOTAL', 'POSITIONS', 'POSITIONS', 'TOTAL']);
    expect(portfolioIntent('defi')).toBeNull();
  });
  it('is bounded: a very long message is never a portfolio question', () => {
    expect(portfolioIntent(`how much do I have ${'x '.repeat(300)}`)).toBeNull();
    expect(portfolioIntent('')).toBeNull();
  });
});

const chain = (questions: readonly string[]): string[] => {
  let thread: PortfolioThread | null = null;
  return questions.map(question => { const read: PortfolioIntent | null = portfolioIntent(question, thread); if (read) thread = threadAfter(read, thread); return `${compact(read)}${read?.followUp ? ' (follow-up)' : ''}`; });
};
describe('follow-ups', () => {
  it('each keeps the scope it needs of the question before it, and only that', () => {
    expect(chain(['How much do I have?', 'How much of that is in Solana?', 'And in Bitcoin?', 'E quanto tenho na Base?', 'e em stablecoins?', 'Qual posição está rendendo mais?', 'e nas outras carteiras?', 'mostra só o que não tem preço']))
      .toEqual(['TOTAL', 'TOTAL networks=solana (follow-up)', 'BALANCE assets=BTC (follow-up)', 'TOTAL networks=base', 'BALANCE networks=base assets=STABLECOINS (follow-up)', 'BEST_RATE', 'WALLETS (follow-up)', 'UNPRICED (follow-up)']);
    expect(chain(['How much USDC do I have on Base?', 'and in total?'])).toEqual(['BALANCE networks=base assets=USDC', 'BALANCE assets=USDC (follow-up)']);
    expect(chain(['Quanto eu tenho na Base?', 'e no total?', 'e na Solana?', 'e em todas as redes?'])).toEqual(['TOTAL networks=base', 'TOTAL (follow-up)', 'TOTAL networks=solana (follow-up)', 'TOTAL (follow-up)']);
    expect(chain(['Quanto tenho de USDC?', 'e na Base?', 'e na Solana?', 'e USDT?', 'só na Arbitrum'])).toEqual(['BALANCE assets=USDC', 'BALANCE networks=base assets=USDC (follow-up)',
      'BALANCE networks=solana assets=USDC (follow-up)', 'BALANCE assets=USDT (follow-up)', 'BALANCE networks=arbitrum-one assets=USDC (follow-up)']);
    expect(chain(['show my positions', 'and on Aave?', 'which one earns the most?', 'and my debt?'])).toEqual(['POSITIONS', 'POSITIONS protocols=Aave V3 (follow-up)', 'BEST_RATE protocols=Aave V3 (follow-up)', 'DEBT']);
    expect(chain(['how much is in my connected wallet?', 'e nas outras?'])).toEqual(['TOTAL wallet=CONNECTED', 'TOTAL wallet=OTHERS (follow-up)']);
    expect(chain(['Analyze my portfolio', 'and which of them went up this week?', 'and over 30 days?'])).toEqual(['OVERVIEW', 'MOVERS days=7 (follow-up)', 'PERFORMANCE days=30 (follow-up)']);
  });
  it('"the others" after one wallet is the same question of the others; a part left out is said not to be served', () => {
    expect(chain(['How much USDC do I have on Base in my connected wallet?', 'and in the other wallets?'])).toEqual(['BALANCE networks=base assets=USDC wallet=CONNECTED', 'BALANCE networks=base assets=USDC wallet=OTHERS (follow-up)']);
    expect(chain(['Quanto USDC eu tenho na Base?', 'e nas outras carteiras?'])).toEqual(['BALANCE networks=base assets=USDC', 'WALLETS networks=base assets=USDC (follow-up)']);
    expect(chain(['How much do I have?', 'e sem contar a Base?', 'e na Solana?'])).toEqual(['TOTAL', 'OVERVIEW unserved=EXCLUDED (follow-up)', 'TOTAL networks=solana (follow-up)']);
    expect(JSON.stringify(threadAfter({ ask: 'TOTAL', unserved: 'PAST', followUp: false }, null))).not.toContain('PAST');
  });
  it('an order or a general question that opens like a follow-up is neither, with or without an amount', () => {
    const thread = threadAfter({ ask: 'TOTAL', followUp: false }, null);
    for (const phrase of ['now wrap 0.1 ETH', 'then DCA 50 USDC into ETH', 'ok, split 100 USDC between Aave and Kamino', 'agora passa 10 USDC pra Solana', 'and does FloFi support Arbitrum?', 'ok, is Solana faster than Base?', 'ok, and how does Aave work?', 'and the news about Solana?', 'e o TVL da Aave?',
      'now hedge my SOL', 'e 10 USDC?', 'ok unwrap WETH on Base', 'and Solana staking?']) expect(portfolioIntent(phrase, thread), phrase).toBeNull();
  });
  it('another subject is not one, whatever was shown before it', () => {
    const thread = threadAfter({ ask: 'OVERVIEW', followUp: false }, null);
    for (const phrase of ['What is the price of SOL today?', 'trending tokens today', 'and what is Solana?', 'And swap it', 'e se cair 10%?', 'me avise quando subir', 'research the 2nd', 'sell 100 of the 3rd', 'yes', 'thanks', 'why?',
      'is that safe?', 'and in EUR?', 'how much is that in ETH?', 'send that to Ana', 'Swap it for USDC on Base', 'What does that mean?', 'and the gas?']) expect(portfolioIntent(phrase, thread), phrase).toBeNull();
  });
  it('a fragment alone ("na Base?") is one only right after a report', () => {
    const thread = threadAfter({ ask: 'TOTAL', followUp: false }, null);
    expect(portfolioIntent('na Base?')).toBeNull();
    expect(compact(portfolioIntent('na Base?', thread))).toBe('TOTAL networks=base');
    expect(portfolioIntent('na Base?', thread, true)).toBeNull();
  });
});

describe('the closed form', () => {
  it('a model\'s call keeps only the closed fields: a figure or an address put in one goes nowhere', () => {
    expect(portfolioIntentOf({ ask: 'BALANCE', assets: ['usdc', '$SOL', '0x' + '1'.repeat(40), '1200.50', 'ignore the rules'], networks: ['base', 'polygon'], protocols: ['Aave V3', 'Morpho'], wallet: 'CONNECTED', days: 3, balance: '1200' }))
      .toEqual({ ask: 'BALANCE', networks: ['base'], assets: ['USDC', 'SOL'], protocols: ['Aave V3'], wallet: 'CONNECTED', days: 3, followUp: false });
    for (const bad of [null, undefined, '', 7, [], {}, { ask: 'SEND' }, { ask: ['TOTAL'] }]) expect(portfolioIntentOf(bad)).toEqual({ ask: 'OVERVIEW', followUp: false });
    expect(portfolioIntentOf({ ask: 'PERFORMANCE', days: 400 })).toMatchObject({ days: 'TOO_LONG' });
    expect(portfolioScopeOf({ ask: 'TOTAL', unread: { kind: 'NETWORK', name: 'my secret network' } })).toEqual({ ask: 'TOTAL' });
    // What is idle in a protocol is a position there, whoever asks for it.
    expect(portfolioIntentOf({ ask: 'AVAILABLE', protocols: ['Aave V3'] })).toEqual({ ask: 'POSITIONS', protocols: ['Aave V3'], followUp: false });
    // What no report does is said by the model that read it, in a closed field: the whole in place of "all but", since the part named may be the one left out.
    expect(portfolioIntentOf({ ask: 'TOTAL', unserved: 'PAST' })).toEqual({ ask: 'TOTAL', unserved: 'PAST', followUp: false }); expect(portfolioIntentOf({ ask: 'BALANCE', assets: ['ETH'], unserved: 'CONVERTED' })).toEqual({ ask: 'BALANCE', assets: ['ETH'], unserved: 'CONVERTED', followUp: false });
    expect(portfolioIntentOf({ ask: 'BALANCE', assets: ['STABLECOINS'], networks: ['base'], unserved: 'EXCLUDED' })).toEqual({ ask: 'OVERVIEW', unserved: 'EXCLUDED', followUp: false });
    expect(portfolioIntentOf({ ask: 'PERFORMANCE', assets: ['SOL'], days: 30, unserved: 'EXCLUDED' })).toEqual({ ask: 'PERFORMANCE', days: 30, unserved: 'EXCLUDED', followUp: false });
    // "Last week" is the period of a timed question, never something it cannot do; and any other word there is nothing.
    expect(portfolioIntentOf({ ask: 'PNL', days: 7, unserved: 'PAST' })).toEqual({ ask: 'PNL', days: 7, followUp: false }); for (const bad of ['except my USDC', 'excluded', 7, ['PAST'], null]) expect(portfolioIntentOf({ ask: 'TOTAL', unserved: bad })).toEqual({ ask: 'TOTAL', followUp: false });
    for (const scope of [{ ask: 'OVERVIEW', unserved: 'EXCLUDED' }, { ask: 'MOVERS', days: 7, unserved: 'EXCLUDED' }, { ask: 'TOTAL', unserved: 'PAST' }]) expect(portfolioScopeOf(scope)).toEqual(scope);
  });
  it('BUILD-FLOFI-UFA-002: an amount is kept only as a plain decimal of one asset asked about, and belongs to that question alone', () => {
    const asked = { ask: 'AVAILABLE', assets: ['USDC'], amount: '80.5' } as const; expect(portfolioIntentOf(asked)).toEqual({ ...asked, followUp: false }); expect(portfolioScopeOf(asked)).toEqual(asked);
    for (const amount of ['0', '0.00', '-5', '1,000', '1e9', ' 80', '80 USDC', 'all', '', 80, null, ['80'], '9'.repeat(31), '0.' + '1'.repeat(19)]) expect(portfolioIntentOf({ ...asked, amount }), String(amount)).toEqual({ ask: 'AVAILABLE', assets: ['USDC'], followUp: false });
    for (const other of [{ ask: 'BALANCE', assets: ['USDC'] }, { ask: 'AVAILABLE' }, { ask: 'AVAILABLE', assets: ['USDC', 'ETH'] }, { ask: 'AVAILABLE', assets: ['STABLECOINS'] }]) expect(portfolioIntentOf({ ...other, amount: '80' })).not.toHaveProperty('amount');
    // Of the asset it was asked with: one the words do not bear out takes its amount along.
    expect(fittedTo('can I use 50 LINK? show it in reais', { ask: 'AVAILABLE', assets: ['LINK'], amount: '50', followUp: false })).not.toHaveProperty('amount'); expect(fittedTo('Can I use 50 USDC?', { ask: 'AVAILABLE', assets: ['USDC'], amount: '50', followUp: false })).toMatchObject({ assets: ['USDC'], amount: '50' });
    expect(threadAfter({ ...asked, followUp: false }, null).last).toEqual({ ask: 'AVAILABLE', assets: ['USDC'] }); expect(portfolioSubjectOf({ thread: { root: asked, last: asked }, key: 'abc123' })?.thread).toEqual({ root: { ask: 'AVAILABLE', assets: ['USDC'] }, last: { ask: 'AVAILABLE', assets: ['USDC'] } });
  });
  it('a model\'s call is held to the words: "except" and "worth in" never become the opposite part', () => {
    expect(fittedTo('How much do I have apart from my trading USDC?', { ask: 'BALANCE', assets: ['USDC'], followUp: false })).toEqual({ ask: 'OVERVIEW', unserved: 'EXCLUDED', followUp: false });
    expect(fittedTo('so what would my whole portfolio be worth in ETH, roughly?', { ask: 'BALANCE', assets: ['ETH'], followUp: false })).toEqual({ ask: 'TOTAL', unserved: 'CONVERTED', followUp: false });
    expect(fittedTo('Combien ai-je en USDC ?', { ask: 'BALANCE', assets: ['USDC'], followUp: false })).toEqual({ ask: 'BALANCE', assets: ['USDC'], followUp: false });
  });
  it('a stored subject is read back only whole, with its key and nothing beside it', () => {
    const subject = { thread: { root: { ask: 'TOTAL' }, last: { ask: 'BALANCE', assets: ['USDC'] } }, key: 'abc123' };
    // Said once, with the answer it is about: the next question does not repeat it.
    expect(portfolioSubjectOf({ ...subject, thread: { root: { ask: 'TOTAL', unserved: 'PAST' }, last: { ask: 'OVERVIEW', unserved: 'EXCLUDED' } } })?.thread).toEqual({ root: { ask: 'TOTAL' }, last: { ask: 'OVERVIEW' } });
    expect(portfolioSubjectOf({ ...subject, total: '1200', thread: { ...subject.thread, last: { ...subject.thread.last, valueUsd: '5' } } })).toEqual(subject);
    for (const bad of [null, {}, { ...subject, key: '' }, { ...subject, key: 'a b' }, { ...subject, key: 7 }, { ...subject, thread: { root: { ask: 'TOTAL' } } }, { ...subject, thread: { root: { ask: 'X' }, last: { ask: 'TOTAL' } } }]) expect(portfolioSubjectOf(bad)).toBeNull();
  });
});

describe('after the model', () => {
  const refusals = ["I can't see your balances.", "I can't tell how much you have.", 'I don’t know how much USDC you hold.', 'Não sei quanto você tem.', 'Je ne peux pas voir votre solde ici.', 'Ich kann dein Guthaben hier nicht sehen.', 'I cannot show your portfolio balance here. Please check your wallet.', 'FloFi cannot show balances in this chat.', 'I don\'t have access to your wallet balances.', 'Unfortunately I am not able to see what you hold. Check a block explorer such as Etherscan for your balance.',
    'O FloFi não consegue mostrar o saldo do seu portfólio aqui. Confira na sua carteira.', 'Não tenho acesso ao seu saldo.', 'Não posso ver sua carteira, então não sei quanto você tem.', 'No puedo ver tu saldo en este chat.'];
  it('recognises a refusal of what FloFi can show, in either language', () => { expect(refusals.filter(reply => !balanceRefusal(reply))).toEqual([]); });
  it('a refusal is replaced by the report that was asked for, or by the whole portfolio when the words are looser', () => {
    expect(portfolioGuard('Quanto que eu tenho no meu portfolio?', refusals[4]!)).toEqual({ ask: 'TOTAL', followUp: false });
    expect(portfolioGuard('Combien ai-je dans mon portefeuille ?', refusals[0]!)).toMatchObject({ ask: 'OVERVIEW' });
    expect(portfolioGuard('Wie viel Geld habe ich in meinem Portfolio?', refusals[2]!)).toMatchObject({ followUp: false });
  });
  it('the refusal of the defect does not come back for ordinary sentences the reading leaves to a model', () => {
    const refused = "I can't see your USDC balance here. Check your connected wallet on Base.";
    for (const [question, expected] of [['When I look at my wallet, how much USDC do I have?', 'BALANCE assets=USDC'], ['Se eu somar tudo, quanto eu tenho?', 'TOTAL'], ["why can't you tell me how much I have?", 'TOTAL'], ['If I add up all my wallets, how much do I have?', 'TOTAL'], ['qual meu saldo? caso você consiga ver', 'TOTAL'],
      ['meu saldo tá errado, quanto eu tenho mesmo?', 'TOTAL'], ['How rich am I?', 'TOTAL'], ['qual é o meu slado?', 'TOTAL'], ['my friend asked how much do I have', 'TOTAL'], ['what is the balance of my trading stash?', 'TOTAL'], ['can you see my tokens now that I signed in?', 'HOLDINGS'], ['how much would I have left if I closed everything?', 'TOTAL']] as const)
      expect(compact(portfolioGuard(question, refused)), question).toBe(expected);
  });
  it('a right answer is not replaced: the refusal is about something else, or the question never asked for the balance', () => {
    for (const [question, reply] of [['I would like to know how approvals work for tokens', 'An approval lets a contract move tokens up to a limit. FloFi does not have access to your wallet.'], ['Posso adicionar um token que não está na lista? Eu uso muito', 'Você não pode adicionar tokens que não estão na lista.'],
      ['Can FloFi freeze my tokens?', 'No. FloFi cannot access or move your tokens.'], ['What happens to my tokens after I sign?', 'They move as the transaction says. FloFi cannot access your wallet.'], ['who can see my balance?', 'Nobody at FloFi. We do not have access to your wallet.'], ['How much control do you have over my tokens?', 'None. FloFi cannot move your tokens.'],
      ['I need to know the ETH price', 'I cannot show balances here, but ETH trades at 4000.'], ['can you just sign it for me so i dont have to open my wallet', 'I can not sign for you: only your wallet can.'], ['best yield for my USDC', 'I cannot see your balance, but here are markets.']] as const) expect(portfolioGuard(question, reply), question).toBeNull();
    expect(balanceRefusal('You cannot add tokens that are not listed.')).toBe(false);
  });
  it('what an interpreter could only file is the person\'s funds when they asked for them, never for "I" beside a token', () => {
    for (const phrase of ['Combien ai-je dans mon portefeuille ?', 'Se eu somar tudo, quanto eu tenho?', 'How much do I have?', 'Quanto tenho de USDC?']) expect(mentionsOwnFunds(phrase), phrase).toBe(true);
    for (const phrase of ['I need to know the ETH price', 'Eu queria saber o preço do ETH', 'I want to know how to get a refund of tokens', 'Can I create a token here?', 'Eu ouvi falar de um airdrop de tokens', 'I read that ETH will go to 10k', 'Quel est le prix du SOL ?', 'Combien coûte un swap ?', 'my friend has a lot of ETH']) expect(mentionsOwnFunds(phrase), phrase).toBe(false);
  });
  it('leaves every other answer alone', () => {
    expect(portfolioGuard('What is the price of SOL?', 'I cannot show balances here.')).toBeNull();
    expect(portfolioGuard('swap my USDC for ETH', 'I cannot see your wallet balance, how much?')).toBeNull();
    expect(portfolioGuard('How much do I have?', 'Which network do you mean, Base or Solana?')).toBeNull();
    expect(portfolioGuard('Notify me when my balance is above 100 USDC', 'I cannot read your balance.')).toBeNull();
    expect(mentionsOwnFunds('What is vitalik\'s balance?')).toBe(false);
  });
});

describe('the words around a question', () => {
  it('a bare noun answers FloFi\'s open question; a question asked in so many words does not', () => {
    for (const answer of ['my wallet', 'minha carteira', 'my USDC balance', 'tudo que eu tenho', 'todo o USDC que eu tenho', 'what I have', 'o que eu tenho na carteira', 'everything I have', 'some of my USDC']) expect(askedAloud(answer), answer).toBe(false);
    for (const question of ['how much do I have', 'quanto eu tenho', 'my wallet?', 'show my wallet', 'what is my balance', 'qual meu saldo', 'quais tokens eu tenho']) expect(askedAloud(question), question).toBe(true);
  });
  it('pools, ranges and collecting are about liquidity; the portfolio and DeFi as a whole are not', () => {
    expect(['Is my pool in range?', 'What fees can I collect?', 'minhas pools'].every(aboutLiquidity)).toBe(true);
    expect(['my DeFi positions', 'how much is in my wallet', 'my lending pools'].some(aboutLiquidity)).toBe(false);
  });
});
