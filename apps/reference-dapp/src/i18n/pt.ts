// SPDX-License-Identifier: AGPL-3.0-only
import { portugueseFinancialExecution } from './pt-financial-execution';
import { portugueseSolanaLendingExec } from './pt-solana-lending-exec';
import { portugueseJupiterPerps } from './pt-jupiter-perps';
import { portugueseSolanaLendingCards } from './pt-solana-lending-cards';
import { portugueseIntegratedFee } from './pt-integrated-fee';
import { portugueseSolanaLendingChat } from './pt-solana-lending-chat';
import { portugueseMarketIntelligenceChat } from './pt-market-intelligence-chat';
import { portugueseMarketExecution } from './pt-market-execution';
import { portuguesePortfolioIntelligenceChat } from './pt-portfolio-intelligence-chat';
import { portuguesePortfolioChat } from './pt-portfolio-chat';
import { portugueseYieldChat } from './pt-yield-chat';
import { portuguesePriceHistory } from './pt-price-history';
import { portugueseMarketMonitoringChat } from './pt-market-monitoring-chat';
import { portugueseSolanaLendingSurfaces } from './pt-solana-lending-surfaces';
import { portugueseSolanaLendingDashboard } from './pt-solana-lending-dashboard';
import { portugueseCrossChain } from './pt-cross-chain';
import { portugueseLocalRuntime } from './pt-local-runtime';
import { portugueseBridges } from './pt-bridges';
import { portugueseLifecycle } from './pt-lifecycle';
import { portuguesePermissions } from './pt-permissions';
import { portugueseSimulation } from './pt-simulation';
import { portuguesePools } from './pt-pools';
import { portugueseLending } from './pt-lending';
import { portugueseNetworks } from './pt-networks';
import { portugueseReview } from './pt-review';
import { portugueseAuthoring } from './pt-authoring';
import { productPortuguese } from './pt-product';
import { domainPortuguese } from './pt-domain';
import { portugueseWallets } from './pt-wallets';
import { portugueseAutomationComplete } from './pt-automation-complete';
import { portugueseAutomaticMode } from './pt-automatic-mode';
import { portugueseScheduledPayments } from './pt-scheduled-payments';
import { portugueseAddFunds } from './pt-add-funds';
import { portugueseAutomations } from './pt-automations';
import { portugueseAutomationConditions } from './pt-automation-conditions';
import { portugueseConditionEditor } from './pt-condition-editor';
import { portugueseConditionAuthoring } from './pt-condition-authoring';
import { portugueseGuardianAuthoring } from './pt-guardian-authoring';
import { portugueseGuardianChannel } from './pt-guardian-channel';
import { portugueseGuardianChat } from './pt-guardian-chat';
import { portugueseGuardianEngine } from './pt-guardian-engine';
import { portugueseGuardianNotify } from './pt-guardian-notify';
import { portugueseGuardianPage } from './pt-guardian-page';
import { portugueseGuardianPrepare } from './pt-guardian-prepare';
import { portugueseYieldAutomation } from './pt-yield-automation';
import { portuguesePortfolioStrategy } from './pt-portfolio-strategy';
import { portugueseGuardianView } from './pt-guardian-view';
import { portugueseDelegation } from './pt-delegation';
import { portugueseRobinhood } from './pt-robinhood';
import { portugueseBase } from './pt-base';
import { portugueseSolanaComposition } from './pt-solana-composition';
import { portugueseSolanaMainnet } from './pt-solana-mainnet';
import { portugueseLearning } from './pt-learning';
import { portugueseExecutionUx } from './pt-execution-ux';
import { portugueseSmartAccountTransfer } from './pt-smart-account-transfer';
import { portugueseWorkflowRuns } from './pt-workflow-runs';
import { portugueseUserFunded } from './pt-user-funded';
import { portugueseDependencyModes } from './pt-dependency-modes';
import { portugueseMainnetProduct } from './pt-mainnet-product';
import { portugueseConcurrency } from './pt-concurrency';
import { portugueseUniversalBridge } from './pt-universal-bridge';
import { portugueseBuyBitcoin } from './pt-buy-bitcoin';
import { portugueseBitcoinSend } from './pt-bitcoin-send';
import { portugueseBitcoinCrosschain } from './pt-bitcoin-crosschain';
import { portugueseBitcoinOriginSurfaces } from './pt-bitcoin-origin-surfaces';
import { portugueseBitcoinOriginRuns } from './pt-bitcoin-origin-runs';
import { portugueseBitcoinOriginAgents } from './pt-bitcoin-origin-agents';
import { portugueseCatalogReliability } from './pt-catalog-reliability';
import { portugueseWorkflowExecution } from './pt-workflow-execution';
import { portugueseConversation } from './pt-conversation';
import { portugueseTransferMessages } from './pt-transfer-messages';
import { portugueseChatE2eFix } from './pt-chat-e2e-fix';
import { portugueseE2eReliability } from './pt-e2e-reliability';
import { portugueseStatusTruth } from './pt-status-truth';
import { portugueseBridgeLiveFix } from './pt-bridge-live-fix';
import { portugueseBuildEntry } from './pt-build-entry';
import { portugueseChatEditor } from './pt-chat-editor';
import { portugueseChatDashboard } from './pt-chat-dashboard';
import { portugueseExecutionUxReliability } from './pt-execution-ux-reliability';
import { portuguesePortfolio } from './pt-portfolio';
import { portugueseIdentityRecovery } from './pt-identity-recovery';
import { portugueseAmountShortcuts } from './pt-amount-shortcuts';
import { portugueseAccounts } from './pt-accounts';
import { portugueseWallet } from './pt-wallet';
import { portuguesePrivy } from './pt-privy';
import { portugueseBuilderCanvas } from './pt-builder-canvas';
import { portugueseAaveExpansion } from './pt-aave-expansion';
import { portugueseEditorRuns } from './pt-editor-runs';
import { portugueseFlight } from './pt-flight';
import { portugueseApprovedUx } from './pt-approved-ux';
import { portugueseApprovedUxPages } from './pt-approved-ux-pages';
import { portugueseApprovedUxEditor } from './pt-approved-ux-editor';
import { portugueseLocaleContract } from './pt-locale-contract';
import { portugueseExecutionContinuity } from './pt-execution-continuity';
import { portugueseMainnetExec } from './pt-mainnet-exec';
import { portugueseWalletResolution } from './pt-wallet-resolution';
import { portugueseBetaUxIntelligence } from './pt-beta-ux-intelligence';
import { portugueseRound2Requote } from './pt-round2-requote';
import { portugueseExecutionReliability } from './pt-execution-reliability';
import { portugueseNoraBridge } from './pt-nora-bridge';
import { portugueseRound2Frontend } from './pt-round2-frontend';
import { portugueseGasCircle } from './pt-gas-circle';
import { portugueseGasKora } from './pt-gas-kora';
import { portugueseGasZeroEx } from './pt-gas-zerox';
import { portugueseSavedRecipients } from './pt-saved-recipients';
import { portugueseCopilotAssist } from './pt-copilot-assist';
import { portugueseLiquidityExecution, portugueseLiquidityPositionValues } from './pt-liquidity-execution';
import { portugueseProductFix002 } from './pt-product-fix-002';
import { portugueseStrategyPerformance } from './pt-strategy-performance';
import { portugueseLiveCanvasActivity } from './pt-live-canvas-activity';
import { portugueseUxEditorFinops } from './pt-ux-editor-finops';
import { portugueseUxGuidelines } from './pt-ux-guidelines';
import { portugueseUxRefinement, portugueseUxRefinementParameterized } from './pt-ux-refinement';
import { portugueseEditorFidelity } from './pt-editor-fidelity';
import { portugueseGlobalPrecision } from './pt-global-precision';
import { portugueseChannelExecutionParity } from './pt-channel-execution-parity';
import { portugueseSigningCardV2 } from './pt-signing-card-v2';
import { portugueseBatchPayment } from './pt-batch-payment';
import { portugueseAutomationCanvas } from './pt-automation-canvas';
import { portugueseSolanaBatchPayment } from './pt-solana-batch-payment';
/** English source messages are stable presentation keys. Technical identifiers never enter this catalog. */
export const portuguese: Readonly<Record<string, string>> = {
  // BUILD-FLOFI-AUTOMATION-SOLANA-003: scheduled Solana payments. First, so that a sentence another page already says keeps its words.
  ...portugueseScheduledPayments,
  ...portugueseAddFunds,
  // CG-004: Market Intelligence in the chat (new keys only), first so every existing translation of a shared word still wins.
  ...portugueseMarketIntelligenceChat,
  ...portugueseMarketExecution,
  ...portuguesePortfolioIntelligenceChat,
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: portfolio answers in the chat (new keys), first so every existing translation of a shared word still wins.
  ...portuguesePortfolioChat,
  ...portugueseYieldChat, ...portuguesePriceHistory,
  ...portugueseMarketMonitoringChat,
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend (new keys only), first so every existing translation of a shared word still wins.
  ...portugueseSolanaLendingExec,
  ...portugueseJupiterPerps,
  ...portugueseSolanaLendingCards,
  ...portugueseIntegratedFee,
  ...portugueseSolanaLendingChat,
  ...portugueseSolanaLendingSurfaces,
  ...portugueseSolanaLendingDashboard,
  // BUILD-FLOFI-UNIFIED-COPILOT-001: Saved recipients (new keys only), first so every existing translation of a shared word still wins.
  ...portugueseSavedRecipients,
  ...portugueseBatchPayment,
  // BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card (new keys).
  ...portugueseAutomationCanvas,
  // KAN-20: the Solana Batch Payment run (Editor and /approve): new keys only.
  ...portugueseSolanaBatchPayment,
  // UX-01/02/03/05 (owner guidelines of 21-11-2026): new keys only.
  ...portugueseUxGuidelines,
  ...portugueseCopilotAssist,
  // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): new keys only.
  ...portugueseLiquidityExecution,
  ...portugueseCatalogReliability,
  ...portugueseWorkflowExecution,
  // BUILD-FLOFI-BUILDER-UX-002: new keys only, first so every existing translation of a shared word still wins.
  ...portugueseBuilderCanvas,
  ...portugueseAaveExpansion,
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the Editor's "Run workflow" (new keys only).
  ...portugueseEditorRuns,
  // BUILD-FLOFI-FLIGHT-001: new keys only.
  ...portugueseFlight,
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the wallet portfolio widget, first so every existing translation of a shared word still wins.
  ...portuguesePortfolio,
  ...portugueseIdentityRecovery,
  ...portugueseAmountShortcuts,
  // BUILD-FLOFI-E2E-RELIABILITY-001 (#149): new keys only, first so every existing translation still wins.
  ...portugueseStatusTruth,
  // BUILD-FLOFI-AUTH-WALLETS-001: first, so every existing product translation of a shared word keeps precedence.
  // FloFi Wallet first: where both catalogues translate the same English text, the product's account wording wins.
  ...portugueseWallet,
  ...portugueseAccounts,
  ...portuguesePrivy,
  // BUILD-AUTOMATION-001/002: first, so an existing product translation of a shared word keeps precedence.
  ...portugueseFinancialExecution,
  ...portugueseDelegation,
  ...portugueseMainnetProduct,
  ...portugueseConcurrency,
  ...portugueseUniversalBridge,
  ...portugueseBuyBitcoin,
  ...portugueseAutomations,
  ...portugueseAutomationConditions,
  ...portugueseConditionEditor,
  ...portugueseConditionAuthoring,
  ...portugueseGuardianAuthoring,
  ...portugueseGuardianChannel,
  ...portugueseGuardianChat,
  ...portugueseGuardianEngine,
  ...portugueseGuardianNotify,
  ...portugueseGuardianPage,
  ...portugueseGuardianPrepare,
  ...portugueseYieldAutomation,
  ...portuguesePortfolioStrategy,
  ...portugueseGuardianView,
  ...portugueseRobinhood,
  ...portugueseBase,
  ...portugueseSolanaComposition,
  ...portugueseSolanaMainnet,
  ...portugueseLearning,
  ...portugueseExecutionUx,
  ...portugueseSmartAccountTransfer,
  ...portugueseWorkflowRuns,
  ...portugueseUserFunded,
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: dependency consumption modes, stale dependent amounts, the bridge-fee minimum (new keys).
  ...portugueseDependencyModes,
  ...portugueseConversation,
  ...portugueseTransferMessages,
  ...portugueseChatE2eFix,
  ...portugueseE2eReliability,
  ...portugueseBridgeLiveFix,
  ...portugueseBuildEntry,
  ...portugueseChatEditor,
  ...portugueseChatDashboard,
  'Automation workflow': 'Fluxo da automação',
  'Prepared by your FloFi automation. Simulate and review before executing.': 'Preparado pela sua automação FloFi. Simule e revise antes de executar.',
  'Loading your exact automation workflow…': 'Carregando o fluxo exato da sua automação…',
  'Automation provenance': 'Origem da automação',
  'Retry loading proposal': 'Tentar carregar a proposta novamente',
  'Recover execution': 'Recuperar execução',
  'Native transfer': 'Transferência nativa',
  'Add transfer': 'Adicionar transferência',
  'Transfer settings': 'Configurações da transferência',
  'Configure Transfer': 'Configurar transferência',
  'Review Transfer change': 'Revisar alteração da transferência',
  // UX-005 / UX-001: the transfer action is presented as Send, with its destination ("To") on the card.
  'Add send': 'Adicionar envio', 'Add Send': 'Adicionar envio', 'Send settings': 'Configurações do envio', 'Configure Send': 'Configurar envio',
  'Review Send change': 'Revisar alteração do envio', 'Calculating…': 'Calculando…', 'Calculating estimate…': 'Calculando estimativa…', 'Quote unavailable': 'Cotação indisponível', 'Quote unavailable: the provider returned no usable quote for this swap and amount. Try again, or simulate to see the provider’s full answer.': 'Cotação indisponível: o provedor não retornou uma cotação utilizável para esta troca e este valor. Tente novamente ou simule para ver a resposta completa do provedor.',
  'This step uses the output of an earlier step, so its quote is calculated when you simulate the workflow.': 'Esta etapa usa o resultado de uma etapa anterior, por isso a cotação é calculada quando você simular o fluxo.',
  'Test networks are not available in FloFi. Choose a mainnet for this swap.': 'As redes de teste não estão disponíveis na FloFi. Escolha uma mainnet para esta troca.',
  'A live estimate is not available for this action on this network. Simulate to get the provider quote.': 'Não há estimativa em tempo real para esta ação nesta rede. Simule para obter a cotação do provedor.',
  'The network did not answer consistently, so no quote is shown. Try again shortly.': 'A rede não respondeu de forma consistente, por isso nenhuma cotação é exibida. Tente novamente em instantes.',
  'The wallet balance is lower than this amount. Reduce the amount or add funds.': 'O saldo da carteira é menor que este valor. Reduza o valor ou adicione fundos.',
  'Reference {0}': 'Referência {0}',
  'FloFi could not reach its quote service. Check your connection and try again.': 'A FloFi não conseguiu acessar o serviço de cotação. Verifique sua conexão e tente novamente.',
  'Sign in to create or import FloFi wallets that stay with your account. Wallets added here are saved on this device only.': 'Entre para criar ou importar carteiras FloFi que ficam na sua conta. As carteiras adicionadas aqui são salvas apenas neste dispositivo.',
  'Your FloFi wallet is still loading in this page. Try again in a moment.': 'Sua carteira FloFi ainda está carregando nesta página. Tente novamente em instantes.',
  '{0} address copied.': 'Endereço de {0} copiado.', 'Create new workflow': 'Criar novo fluxo', 'Which wallet should I send it to?': 'Para qual carteira devo enviar?',
  'That is not a valid address on this network. Paste the full destination wallet address.': 'Esse não é um endereço válido nesta rede. Cole o endereço completo da carteira de destino.', 'To': 'Para', 'Your connected wallet': 'Sua carteira conectada',
  'This network sends only to your connected wallet.': 'Esta rede envia apenas para a sua carteira conectada.',
  'Paste or type the destination wallet address': 'Cole ou digite o endereço da carteira de destino',
  'Enter a valid recipient address for this network.': 'Digite um endereço de destino válido para esta rede.',
  'Enter the recipient address.': 'Digite o endereço de destino.',
  'Send {0} to your wallet': 'Enviar {0} para a sua carteira', 'Send {0} to {1}': 'Enviar {0} para {1}', 'Wallet send': 'Envio pela carteira',
  'Sending to the same wallet returns the funds; only the network fee is spent.': 'Enviar para a mesma carteira devolve os fundos; só a taxa de rede é gasta.',
  'Source amount (ETH)': 'Valor de origem (ETH)',
  'Automation proposal': 'Proposta de automação',
  'Schedule': 'Agendamento',
  'Creating automation…': 'Criando automação…',
  'Review this automation proposal. Nothing is created until you choose Create automation.': 'Revise esta proposta de automação. Nada é criado até você escolher Criar automação.',
  'Which asset should this automation watch or trade?': 'Qual ativo esta automação deve acompanhar ou negociar?',
  'Should this automation repeat every day?': 'Esta automação deve se repetir todos os dias?',
  'Should FloFi only check the asset, or prepare a trade?': 'A FloFi deve apenas verificar o ativo ou preparar uma negociação?',
  'Should FloFi prepare a buy or a sell?': 'A FloFi deve preparar uma compra ou uma venda?',
  'What amount and input asset should each proposal spend?': 'Qual valor e ativo de entrada cada proposta deve gastar?',
  'Which network should this automation use? Name the test network or mainnet explicitly.': 'Qual rede esta automação deve usar? Indique explicitamente a rede de teste ou a rede principal.',
  'The input asset does not match this automation route.': 'O ativo de entrada não corresponde a esta rota de automação.',
  'This network has no native ETH automation route; it trades WETH. Ask for WETH to use it.': 'Esta rede não tem rota de automação para ETH nativo; ela negocia WETH. Peça WETH para usá-la.',
  'This automation route is not supported.': 'Esta rota de automação não é suportada.',
  'At what time should FloFi check this every day?': 'A que horas a FloFi deve verificar isto todos os dias?',
  'What USD price threshold and direction should trigger the proposal?': 'Qual limite de preço em USD e direção devem gerar a proposta?',
  'Check the automation amount, schedule and threshold.': 'Verifique o valor, o agendamento e o limite da automação.',

  'Editor navigation': 'Navegação do editor',
  'Simulation workspace navigation': 'Navegação do espaço de simulação',
  'Execution workspace navigation': 'Navegação do espaço de execução',
  'Canvas': 'Canvas',
  ...productPortuguese,
  ...portugueseWallets,
  ...portugueseCrossChain,
  ...portugueseLocalRuntime,
  ...portugueseBridges,
  ...portugueseLifecycle,
  ...portugueseAuthoring,
  ...portugueseReview,
  ...portugueseNetworks,
  ...portugueseLending,
  ...portuguesePools,
  ...portugueseSimulation,
  ...portuguesePermissions,
  ...domainPortuguese,
  'Dashboard': 'Painel', 'Build': 'Criar', 'Simulate': 'Simular', 'Execute': 'Executar',
  'Settings': 'Configurações', 'Settings options': 'Opções de configurações', 'Language': 'Idioma', 'Theme': 'Tema',
  'Support': 'Suporte', 'Disconnect': 'Desconectar', 'Connect Wallet': 'Conectar carteira', 'Connect wallet': 'Conectar carteira',
  'Wallet': 'Carteira', 'Wallets': 'Carteiras', 'Credentials': 'Credenciais', 'Agents': 'Agentes', 'Passkeys': 'Chaves de acesso',
  'Environment': 'Ambiente', 'Network': 'Rede', 'Networks': 'Redes', 'Active network': 'Rede ativa',
  'Testnet': 'Rede de testes', 'Mainnet': 'Rede principal', 'Unknown': 'Desconhecida', 'EVM Default': 'EVM Default', 'Solana Default': 'Solana Default',
  'Wallet not connected': 'Carteira desconectada', 'Wallet connection': 'Conexão da carteira',
  'Restoring wallet…': 'Restaurando a carteira…',
  'FloFi Beta Mainnet — Real funds are enabled. Review every transaction before signing.':
    'FloFi Beta Mainnet — Operações com fundos reais estão habilitadas. Revise cada transação antes de assinar.',
  'Shown as': 'Mostrado como',
  'Any catalog asset by symbol or name, or a contract / mint written as address@decimals (identity verified on chain at Simulate). A valid asset does not guarantee a route.':
    'Qualquer ativo do catálogo por símbolo ou nome, ou um contrato / mint escrito como endereço@decimais (identidade verificada on-chain na Simulação). Um ativo válido não garante uma rota.',
  'Search by symbol, name or contract…': 'Pesquisar por símbolo, nome ou contrato…',
  'Search by symbol or mint…': 'Pesquisar por símbolo ou mint…',
  'Search Solana tokens': 'Pesquisar tokens Solana',
  'Loading Solana tokens…': 'Carregando tokens Solana…',
  'Solana tokens are unavailable right now.': 'Os tokens Solana estão indisponíveis neste momento.',
  'No verified Solana token matches this search.': 'Nenhum token Solana verificado corresponde a esta pesquisa.',
  'Solana token results': 'Resultados de tokens Solana',
  '{0} verified Solana tokens · type to search': '{0} tokens Solana verificados · escreva para pesquisar',
  'Same verified set as Swap (SOL, USDC, USDT). Another mint: write address@decimals (verified on chain at Simulate). A match does not guarantee a route.':
    'O mesmo conjunto verificado do Swap (SOL, USDC, USDT). Outro mint: escreva endereço@decimais (verificado on-chain na Simulação). Uma correspondência não garante uma rota.',
  '{0} shortcuts': 'Atalhos de {0}',
  'Workflow stages': 'Etapas do fluxo', 'Skip to workspace': 'Ir para a área de trabalho',
  'Workflow workspace': 'Área do fluxo', 'Simulation workspace': 'Área de simulação', 'Execution workspace': 'Área de execução',
  'Navigation': 'Navegação', 'Open navigation': 'Abrir navegação', 'Close navigation': 'Fechar navegação', 'Log out': 'Sair',
  // BUILD UX POLISH 004: the desktop rail's chevron (UX-01) and the logo's destination (UX-02).
  'Expand navigation': 'Expandir navegação', 'Collapse navigation': 'Recolher navegação', 'FloFi — go to the Dashboard': 'FloFi — ir para o Painel',
  'Switch networks before execution': 'Mude de rede antes de executar', 'Workflow network:': 'Rede do fluxo:',
  'Technical connection details': 'Detalhes técnicos da conexão', 'Clear this app’s wallet connection. Wallet permissions are managed in your wallet.': 'Desconectar a carteira deste app. As permissões são gerenciadas na carteira.',
  'Current language:': 'Idioma atual:', 'Current theme:': 'Tema atual:', 'Switch to Português': 'Mudar para português', 'Switch to English': 'Mudar para inglês',
  'Switch to Light theme': 'Mudar para o tema claro', 'Switch to Dark theme': 'Mudar para o tema escuro', 'Light': 'Claro', 'Dark': 'Escuro',
  'Save workflow': 'Salvar fluxo', 'Rename workflow': 'Renomear fluxo', 'Workflow name': 'Nome do fluxo',
  'Workflow saved.': 'Fluxo salvo.', 'Saving workflow…': 'Salvando o fluxo…', 'Save': 'Salvar', 'Saved': 'Salvo',
  'Saved workflows': 'Fluxos salvos', 'Workflows': 'Fluxos', 'Open workflow': 'Abrir fluxo', 'Never executed': 'Nunca executado',
  'No saved workflows yet.': 'Ainda não há fluxos salvos.', 'Verify wallet ownership to save and reopen workflows.': 'Verifique a titularidade da carteira para salvar e reabrir fluxos.',
  'Connect your wallet to save workflows.': 'Conecte a carteira para salvar fluxos.', 'Configure the workflow before saving.': 'Configure o fluxo antes de o salvar.',
  'Workflow saving is unavailable. Try again.': 'Não é possível salvar o fluxo. Tente novamente.',
  'Workflows are temporarily unavailable. Try again.': 'Os fluxos estão temporariamente indisponíveis. Tente novamente.',
  'Showing up to 100 workflows.': 'A mostrar até 100 fluxos.',
  'This workflow was updated in another session. Reopen it before saving.': 'Este fluxo foi atualizado em outra sessão. Reabra-o antes de salvar.',
  'Workflow restored. Simulate again before reviewing.': 'Fluxo restaurado. Simule novamente antes da revisão.',
  'Simulate fees': 'Simular taxas', 'Simulate workflow': 'Simular fluxo', 'Simulate again': 'Simular novamente', 'Simulate Again': 'Simular novamente',
  'Simulating workflow…': 'Simulando o fluxo…', 'Preparing authorization…': 'Preparando a autorização…', 'Simulation Summary': 'Resumo da simulação', 'Simulation summary': 'Resumo da simulação',
  'Simulation': 'Simulação', 'Expected result': 'Resultado esperado', 'Expected output': 'Saída esperada', 'Expected execution': 'Execução esperada',
  'Quoted output': 'Saída cotada', 'Minimum output': 'Saída mínima', 'Configured slippage': 'Desvio configurado', 'Slippage': 'Desvio', 'Price impact': 'Impacto no preço',
  'Provider': 'Provedor', 'Fees': 'Taxas', 'Network fee': 'Taxa de rede', 'Network fees': 'Taxas de rede', 'Fees & costs': 'Taxas e custos',
  'Costs': 'Custos', 'Limits': 'Limites', 'Warnings': 'Avisos', 'Amount': 'Valor', 'Input': 'Entrada', 'Output': 'Saída',
  'Ready': 'Pronto', 'Needs attention': 'Requer atenção', 'Cannot proceed': 'Não é possível continuar', 'Check workflow': 'Verificar fluxo', 'Check amount': 'Verificar valor',
  'No workflow': 'Sem fluxo', 'No simulation yet': 'Ainda sem simulação', 'Simulation expired': 'Simulação expirada', 'Simulation unavailable': 'Simulação indisponível', 'Simulation failed': 'Falha na simulação',
  'Source balance unavailable': 'Saldo de origem indisponível',
  'Review required again': 'É necessária uma nova revisão', 'Insufficient balance': 'Saldo insuficiente', 'Route unavailable': 'Rota indisponível',
  'Check the workflow configuration on the Canvas before continuing.': 'Verifique a configuração do fluxo no Canvas antes de continuar.',
  'Create a workflow in the Editor first.': 'Crie primeiro um fluxo no Editor.', 'Checking the current workflow before continuing.': 'Verificando o fluxo atual antes de continuar.',
  'Run a simulation to see the expected result.': 'Execute uma simulação para ver o resultado esperado.', 'Run a simulation to see expected execution.': 'Execute uma simulação para ver a execução esperada.',
  'Simulate again to refresh the result before authorization.': 'Simule novamente para atualizar o resultado antes da autorização.',
  'The workflow has changed. Simulate again before continuing.': 'O fluxo mudou. Simule novamente antes de continuar.',
  'Current simulation. Checks run again before continuing.': 'Simulação atual. As verificações são repetidas antes de continuar.',
  'Updating the simulation…': 'Atualizando a simulação…', 'The previous result cannot be used to continue. Simulate again before continuing.': 'O resultado anterior não permite continuar. Simule novamente.',
  'The previous run needs attention before continuing.': 'A execução anterior requer atenção antes de continuar.',
  'Add funds for the network fee, then simulate again.': 'Adicione fundos para a taxa de rede e simule novamente.',
  'Your available balance is too low for this workflow.': 'O saldo disponível é insuficiente para este fluxo.',
  'Your available balance is too low for this workflow. Reduce the amount to what this wallet holds, or add funds, then simulate again.':
    'O saldo disponível é insuficiente para este fluxo. Reduza o valor para o que esta carteira tem, ou adicione fundos, e simule de novo.',
  'This action would leave the lending position below its required safety limit.': 'Esta ação deixaria a posição de empréstimo abaixo do limite de segurança exigido.',
  'This result has expired. Refresh the simulation before continuing.': 'Este resultado expirou. Atualize a simulação antes de continuar.',
  'Simulation is currently unavailable. Try again before continuing.': 'A simulação está indisponível. Tente novamente antes de continuar.',
  'A route is not available for this workflow. Check its tokens and networks on the Canvas.': 'Não há uma rota disponível para este fluxo. Verifique os tokens e redes no Canvas.',
  'The required token approval could not be verified. Simulate again before continuing.': 'Não foi possível verificar a aprovação necessária do token. Simule novamente.',
  'The available collateral or liquidity cannot support this action.': 'A garantia ou liquidez disponível não permite esta ação.',
  'Reconnect the wallet used for this workflow and simulate again.': 'Volte a conectar a carteira usada neste fluxo e simule novamente.',
  'The wallet request was cancelled. Try again when ready.': 'O pedido à carteira foi cancelado. Tente novamente quando estiver pronto.',
  'Estimate unavailable': 'Estimativa indisponível', 'Output estimate unavailable': 'Estimativa de saída indisponível',
  'Approximate read-only output; simulate before review': 'Saída aproximada apenas para consulta; simule antes da revisão',
  'Estimated output; simulate before review': 'Saída estimada; simule antes da revisão',
  'Approximate · {0} · Simulate before review': 'Aproximado · {0} · Simule antes da revisão',
  'Review & Authorization': 'Revisão e autorização', 'AUTHORIZATION': 'AUTORIZAÇÃO', 'Authorization': 'Autorização',
  'Execution limits': 'Limites de execução', 'Permissions': 'Permissões', 'Token approvals': 'Aprovações de tokens',
  'Wallet authorization': 'Autorização da carteira', 'Authorization preview': 'Pré-visualização da autorização', 'Final confirmation': 'Confirmação final',
  'Check what you’re allowing FloFi to do with': 'Verifique o que está permitindo à FloFi fazer com',
  'Ready to approve': 'Pronto para aprovar', 'Review blocked': 'Revisão bloqueada', 'Review approved': 'Revisão aprovada',
  'Approve & Continue': 'Aprovar e continuar', 'Approve & continue': 'Aprovar e continuar', 'Approving…': 'Aprovando…',
  'Approval required': 'Aprovação necessária', 'Approval': 'Aprovação', 'Approved': 'Aprovado', 'Not approved': 'Não aprovado',
  'Review the workflow and limits, then confirm your authorization.': 'Revise o fluxo e os limites e confirme a autorização.',
  'Run a valid simulation before approving this workflow.': 'Execute uma simulação válida antes de aprovar este fluxo.',
  'Review': 'Revisão', 'Edit on the Canvas': 'Editar no Canvas', 'Back to the Canvas': 'Voltar ao Canvas', 'Return to the Canvas': 'Voltar ao Canvas',
  'View technical details': 'Ver detalhes técnicos', 'View details': 'Ver detalhes', 'Technical details': 'Detalhes técnicos',
  'Max slippage': 'Desvio máximo', 'Maximum slippage': 'Desvio máximo', 'Maximum input': 'Entrada máxima', 'Maximum spend': 'Despesa máxima',
  'No transaction is submitted': 'Nenhuma transação é enviada', 'No transaction is submitted until you explicitly sign in your wallet.': 'Nenhuma transação é enviada até assinar explicitamente na carteira.',
  'Manifest itself is not enforced by an on-chain contract': 'O manifesto em si não é imposto por um contrato na blockchain',
  'Execute workflow': 'Executar fluxo', 'Execution': 'Execução', 'Execution status': 'Estado da execução', 'Execution progress': 'Progresso da execução',
  'Waiting for wallet': 'Aguardando a carteira', 'Awaiting wallet': 'Aguardando a carteira', 'Waiting for confirmation': 'Aguardando confirmação',
  'Pending': 'Pendente', 'Completed': 'Concluído', 'Confirmed': 'Confirmado', 'Reconciled': 'Reconciliado', 'Failed': 'Falhou', 'Cancelled': 'Cancelado',
  'Not started': 'Não iniciado', 'Not executed': 'Não executado', 'Executing…': 'Executando…', 'Submitting…': 'Enviando…',
  'Recovery required': 'Recuperação necessária', 'Reconciliation required': 'Reconciliação necessária', 'Recovery': 'Recuperação', 'Evidence': 'Evidência',
  'View evidence': 'Ver evidência', 'Download evidence': 'Baixar evidência', 'View run': 'Ver execução', 'Run details': 'Detalhes da execução',
  'Check status': 'Atualizar status', 'Check result': 'Verificar resultado', 'Refresh status': 'Atualizar status', 'Retry': 'Tentar novamente',
  'Resume': 'Retomar', 'Stop': 'Parar', 'Cancel': 'Cancelar', 'Continue': 'Continuar', 'Close': 'Fechar', 'Refresh': 'Atualizar',
  'Recent activity': 'Atividade recente', 'Recent Activity': 'Atividade recente', 'Execution history': 'Histórico de execuções',
  'No execution history yet.': 'Ainda não há histórico de execuções.', 'No activity yet': 'Ainda sem atividade', 'No runs yet': 'Ainda sem execuções',
  'Runs': 'Execuções', 'Status': 'Estado', 'Last executed': 'Última execução', 'Updated': 'Atualizado', 'Created': 'Criado',
  'Connect your wallet': 'Conecte a carteira', 'Verify wallet': 'Verificar carteira', 'Verify ownership': 'Verificar titularidade', 'Verifying…': 'Verificando…',
  'Verification required': 'Verificação necessária', 'Wallet verification': 'Verificação da carteira', 'Verified': 'Verificado', 'Not verified': 'Não verificado',
  'Loading…': 'Carregando…', 'Loading workflows…': 'Carregando os fluxos…', 'Loading execution history…': 'Carregando o histórico de execuções…',
  'Unavailable': 'Indisponível', 'Try again': 'Tentar novamente', 'Send again': 'Enviar de novo', 'This action is unavailable.': 'Esta ação está indisponível.',
  'Configure the action amount on the Canvas first': 'Configure primeiro o valor da ação no Canvas',
  'Configure the action amount on the Canvas first.': 'Configure primeiro o valor da ação no Canvas.',
  'Configure the action amount first': 'Configure primeiro o valor da ação', 'Edit not applied': 'Alteração não aplicada',
  'Review the workflow configuration on the Canvas before simulating again.': 'Revise a configuração do fluxo no Canvas antes de simular novamente.',
  'Swap': 'Trocar', 'Bridge': 'Transferir entre redes', 'Pool / Liquidity': 'Pool / Liquidez', 'Pool': 'Pool', 'Supply': 'Depositar',
  'Borrow': 'Pedir emprestado', 'Repay': 'Reembolsar', 'Withdraw': 'Sacar', 'Lending': 'Empréstimos', 'Transfer': 'Transferir',
  'Add swap': 'Adicionar troca', 'Add bridge': 'Adicionar transferência entre redes', 'Add pool': 'Adicionar pool', 'Add supply': 'Adicionar depósito',
  'Add borrow': 'Adicionar empréstimo', 'Add repay': 'Adicionar reembolso', 'Add withdraw': 'Adicionar saque', 'Add lending': 'Adicionar empréstimos',
  'Add Supply → Borrow → Swap': 'Adicionar depósito → empréstimo → troca', 'Actions': 'Ações', 'Action': 'Ação', 'action': 'ação', 'actions': 'ações',
  'Source': 'Origem', 'Destination': 'Destino', 'Tokens': 'Tokens', 'Choose token': 'Escolher token', 'Choose network': 'Escolher rede',
  'Choose matching networks': 'Escolha redes compatíveis', 'Configure source asset': 'Configurar ativo de origem', 'Configure destination asset': 'Configurar ativo de destino',
  'Source amount': 'Valor de origem', 'Destination amount': 'Valor de destino', 'Source amount ({0})': 'Valor de origem ({0})',
  'Destination amount (unquoted placeholder)': 'Valor de destino (sem cotação)', 'Review amount': 'Revisar valor', 'Apply amount': 'Aplicar valor',
  'Apply': 'Aplicar', 'Apply proposal': 'Aplicar proposta', 'Dismiss': 'Descartar', 'Review changes': 'Revisar alterações',
  'Delete action': 'Excluir ação', 'Duplicate action': 'Duplicar ação', 'Undo': 'Anular', 'Redo': 'Refazer',
  'Zoom in': 'Ampliar', 'Zoom out': 'Reduzir', 'Fit view': 'Ajustar vista', 'Workflow overview': 'Visão geral do fluxo',
  'Hide token picker': 'Ocultar seleção de tokens', 'Hide bridge picker': 'Ocultar seleção de redes',
  'No supported networks in the connected wallet environment.': 'Não há redes suportadas no ambiente da carteira conectada.',
  'Amount locked': 'Valor bloqueado', 'Select to configure': 'Selecione para configurar', 'Select to edit · simulate before review': 'Selecione para editar · simule antes da revisão',
  'Select to edit · simulate for a live quote': 'Selecione para editar · simule para obter uma cotação atual',
  'Recipient': 'Destinatário', 'Slippage (bps)': 'Desvio (bps)', 'Amount (USDC)': 'Valor (USDC)', 'Amount (WETH)': 'Valor (WETH)',
  'Health factor': 'Fator de saúde', 'Health factor after': 'Fator de saúde após', 'Collateral': 'Garantia', 'Debt': 'Dívida', 'Balance': 'Saldo',
  'Protocol': 'Protocolo', 'Range': 'Intervalo', 'Price': 'Preço', 'Tick': 'Tick', 'Custom': 'Personalizado', 'Full range': 'Intervalo completo',
  'Lower price': 'Preço inferior', 'Upper price': 'Preço superior', 'Minimum': 'Mínimo', 'Maximum': 'Máximo',
  'Guided Chat': 'Conversa guiada', 'Copilot': 'Copilot', 'Send': 'Enviar', 'Send message': 'Enviar mensagem',
  'Your workflow': 'O seu fluxo', 'Start building': 'Começar a criar', 'New workflow': 'Novo fluxo',
  'Coming soon': 'Disponível em breve', 'External wallet': 'Carteira externa', 'Add wallet': 'Adicionar carteira', 'Add funds': 'Adicionar fundos',
  'Reveal key': 'Mostrar chave', 'Delete': 'Excluir', 'Copy address': 'Copiar endereço', 'Address copied.': 'Endereço copiado.',
  'Address could not be copied.': 'Não foi possível copiar o endereço.', 'No connected wallets': 'Sem carteiras conectadas',
  'Connect a wallet from the header to see it here.': 'Conecte uma carteira no cabeçalho para vê-la aqui.',
  'Keep your connected wallets, credentials, and secrets in one place.': 'Mantenha as carteiras conectadas, credenciais e segredos num só lugar.',
  'Add card': 'Adicionar cartão', 'Add secret': 'Adicionar segredo',
  'Connect AI agents and integrations to FloFi with explicit permissions and your authorization.': 'Conecte agentes de IA e integrações à FloFi com permissões explícitas e a sua autorização.',
  'CONNECT AN AGENT': 'CONECTAR UM AGENTE', 'Create client': 'Criar cliente', 'No agent clients yet.': 'Ainda não há clientes de agentes.',
  'Manage device passkeys associated with your FloFi account or session.': 'Gerenciar as chaves de acesso dos dispositivos associadas à conta ou sessão FloFi.',
  'Unlock with a passkey': 'Desbloquear com uma chave de acesso', 'Turn on to add a passkey.': 'Ative para adicionar uma chave de acesso.',
  'No passkeys yet. Add one to get started.': 'Ainda não há chaves de acesso. Adicione uma para começar.',
  'Connect with {0}': 'Conectar com {0}', 'Switch to {0}': 'Mudar para {0}', 'Copy {0} address': 'Copiar endereço de {0}',
  'No wallet found. Install or enable a browser wallet.': 'Nenhuma carteira encontrada. Instale ou ative uma carteira no navegador.',
  'Could not connect. Check your wallet and try again.': 'Não foi possível conectar. Verifique a carteira e tente novamente.',
  'Connect your wallet first.': 'Conecte primeiro a carteira.', 'Could not switch networks. Check your wallet and try again.': 'Não foi possível mudar de rede. Verifique a carteira e tente novamente.',
  // P0 approved UX: new copy of the two helper workstreams, then the final-precedence PT-BR catalog (overrides older PT-PT forms).
  ...portugueseApprovedUxPages,
  ...portugueseApprovedUxEditor,
  // P0 hotfix (execution continuity, layout, Flight and locale): new keys only.
  // P0 hotfix (locale contract): the execution panels' and stores' code → message tables (new keys only).
  ...portugueseLocaleContract,
  ...portugueseExecutionContinuity,
  ...portugueseApprovedUx,
  ...portugueseMainnetExec,
  ...portugueseWalletResolution,
  ...portugueseBetaUxIntelligence,
  ...portugueseRound2Requote,
  ...portugueseRound2Frontend,
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): the network fee paid from the owner's USDC through Circle.
  ...portugueseGasCircle,
  // ADR-0010 §4: Solana network fee paid in USDC/USDT through Pimlico (BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003).
  ...portugueseGasKora,
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: the 0x Gasless swap on Robinhood Chain (new keys, last).
  ...portugueseGasZeroEx,
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: classified nonce refusals, bridge cost disclosure, Log out (new keys, last).
  ...portugueseExecutionReliability,
  ...portugueseNoraBridge,
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001: destination observed, execution status answers, run details and recovery diagnostics (new keys, last).
  ...portugueseExecutionUxReliability,
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: Live Canvas states, History wallet activity and loading states (new keys, last).
  ...portugueseLiveCanvasActivity,
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001: global product areas, the Editor's stage indicator, Simulate panel and Execute review states (new keys, last).
  ...portugueseUxEditorFinops,
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: approved Editor refinement and the simplified execution receipt (new keys, last).
  ...portugueseEditorFidelity,
  ...portugueseGlobalPrecision,
  ...portugueseUxRefinement,
  ...portugueseUxRefinementParameterized,
  // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: the state-aware proposal notice and the mobile wallet handoff (new keys).
  ...portugueseChannelExecutionParity,
  // V2-MCP-APPROVAL-UX-003: the external approval card in the V2 Design System (new keys).
  ...portugueseSigningCardV2,
  // BUILD-BITCOIN-WALLET-003: Send Bitcoin (owner-signed native BTC transfers).
  ...portugueseBitcoinSend,
  // BUILD-FLOFI-PRODUCT-FIX-002: Portfolio liquidity card, position actions and protocol links (new keys).
  ...portugueseProductFix002,
  ...portugueseStrategyPerformance,
  // BUILD-BITCOIN-CROSSCHAIN-004: Bridge from Bitcoin (native BTC through Relay).
  ...portugueseBitcoinCrosschain,
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: Bitcoin-origin conversions in the chat and on the Canvas (new keys).
  ...portugueseBitcoinOriginSurfaces,
  ...portugueseBitcoinOriginRuns,
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion from MCP, a channel or the Developer API on /approve (new keys).
  ...portugueseBitcoinOriginAgents,
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: calendars, reused rules, more actions and conditions of automations (new keys).
  ...portugueseAutomationComplete, ...portugueseAutomaticMode,
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: position Review row values; last, so their templates never shadow another message.
  ...portugueseLiquidityPositionValues,
};
