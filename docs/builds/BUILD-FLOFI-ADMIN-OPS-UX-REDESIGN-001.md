# BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001

Base auditada em 20–21 de novembro de 2026. O HEAD inicial era `a13f824ab0a09f8b4cd0afa4e6f64f1ad7e3270e`. A auditoria de produção leu projeções, tentativas, filas, evidências e o ledger de migrações por `SELECT`. As consultas on-chain foram somente leitura. Os testes de execução usaram dados de loopback e carteiras descartáveis.

## Correções e regressões

| Área | Causa | Correção e cobertura |
| --- | --- | --- |
| Seus fluxos | O diálogo deixava o erro no estado do botão. Ao fechar, a mesma mensagem voltava como um alerta absoluto fora do menu. Os ouvintes de Escape e clique externo só cuidavam do menu. | Cancelar e Escape limpam a recusa e devolvem o foco. A recusa fica no diálogo enquanto ele está aberto. Uma falha de arquivo recebida após fechar o menu é anunciada e sinalizada no botão desse registro, com a mensagem disponível ao reabrir. `owner-history.spec.ts` cobre duas linhas, teclado, clique fora, arquivo e respostas tardias. |
| Exclusão | O estado atual do fluxo omitia autorizações antigas. Todos os bloqueios retornavam o mesmo código. Rascunhos removidos também podiam voltar por uma gravação com versão zero. | A autorização continua a depender do predicado SQL integral. Após a recusa, a resposta pode explicar autorização persistida, atividade ou dependência demonstrável no escopo do proprietário. Um resultado inconclusivo usa a orientação para arquivar. A gravação nova e a exclusão de um rascunho usam o mesmo lock por tenant, proprietário e ID. Um replay de gravação para um ID excluído retorna `WORKFLOW_NOT_FOUND`. Cobertura em `owner-history.pg.test.ts`, `saved-workflow-store.pg.test.ts`, `owner-history-compatibility.pg.test.ts` e `uniswap-position-purge.pg.test.ts`. |
| Admin Ops | O resumo misturava a saúde dos serviços com contagens operacionais e apresentava métricas secundárias antes dos destinos de ação. | Navegação por finalidade com menu móvel de teclado, saúde e incidentes primeiro, três números principais de execução e resumo financeiro com qualidade explícita. Gráficos e detalhes continuam na página. `admin-console.spec.ts` verifica a navegação, os resultados, a tabela numérica e o seletor móvel. |
| FinOps | Um documento longo colocava importação atrás de duas expansões. Falha de leitura da configuração podia parecer falta de ativação. | Quatro áreas com período preservado. A ação CSV abre diretamente o formulário para operadores. A tabela mantém moeda original, fonte FX e a qualidade do registro. O estado do provedor diferencia esquema ausente e leitura indisponível. O cálculo contábil, a precedência, a política de taxas, o CSV para investidores e a impressão preservam os contratos existentes. Cobertura em `admin-console.spec.ts`, `finops-views.test.tsx` e `finops.pg.test.ts`. |
| Incidentes | A triagem consultava divergências sem flag apenas no recorte de falhas recentes. Uma atualização de registro também podia parecer uma verificação de rede. | As quatro telas usam o mesmo ciclo persistido. Mainnet e ambientes não identificados têm prioridade na triagem. A auditoria de Testnet/Devnet/MOCKED permanece acessível. O centro separa aberto, em investigação, aguardando evidência, histórico e resolução verificada. Exibe fonte indisponível, incerteza financeira, evidência e ação segura. Cobertura em `lifecycle.test.ts`, `support-http.pg.test.ts` e `admin-console.spec.ts`. |

## Incidentes verificados em produção

A verificação somente leitura de 20–21 de novembro de 2026 registrou dois casos de aprovação com resultado financeiro `UNKNOWN`,
um incidente de arquivo com resolução verificada e execução `RECONCILED`, e uma divergência histórica de testnet.
Um caso de aprovação aguardava evidência externa e o outro estava estável e exigia revisão do operador. Um recibo conflitante
sozinho não comprova o resultado da tentativa original. Um erro de leitura repetido não acrescenta evidência de liquidação.
O build preservou as regras de observação e de recuperação existentes.

Recibos públicos conflitantes na [Base](https://basescan.org/tx/0x236d2c4fcb9ac8e5c49c31bdf0a14d0a35ee9474cb9f4f0657b7e49e04b139d4) e na [Arbitrum One](https://arbiscan.io/tx/0xd7c93de487dd07550f119597b94f94e27c7303cbce547bb6939c829597fea223).

## Registros “Não iniciado”

A auditoria identificou cinco registros. Dois não apresentavam bloqueios de exclusão na leitura auditada. Três tinham proteções
que exigiam preservação ou arquivamento. Qualquer solicitação real volta a validar essas condições antes de alterar o estado.
O build mantém a proteção contra a recriação de rascunhos excluídos. A auditoria não excluiu registros.

Os originais dessas verificações, com referências para diagnóstico, foram preservados em armazenamento restrito.

## Evidência de navegador

As capturas foram geradas com fixtures e um PostgreSQL de loopback. Os perfis de certificação `admin-console` e `owner-history` armazenam as capturas posteriores em `playwright-results/admin-console` (shard 1) e `playwright-results/owner-history` (shard 5).

| Tela | Antes | Depois |
| --- | --- | --- |
| Overview desktop | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-overview-desktop.png) | [Resumo operacional](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-overview-desktop.png) |
| Overview móvel | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-overview-mobile.png) | [Resumo](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-overview-mobile.png) · [Menu](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-navigation-mobile.png) |
| FinOps desktop | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-finops-desktop.png) | [Áreas financeiras](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-finops-desktop.png) |
| FinOps móvel | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-finops-mobile.png) | [Visão financeira](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-finops-mobile.png) · [Importar CSV](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-finops-import-mobile.png) |
| Incidentes desktop | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-support-desktop.png) | [Triagem de produção](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-support-desktop.png) |
| Incidentes móvel | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-support-mobile.png) | [Auditoria de testnet](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-support-mobile.png) |
| Seus fluxos após clicar fora | [Alerta flutuante](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-history-mobile.png) | [Alerta limpo](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-history-mobile.png) |
| Recusa com diálogo aberto | [HEAD](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/before-history-dialog-mobile.png) | [Desktop](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-history-dialog-desktop.png) · [Móvel](BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001/after-history-dialog-mobile.png) |

## Validação local

- `pnpm check` passou. Foram verificados build, lint, typecheck, 11 exportações de schema e 9.787 testes unitários, com dois skips previstos pelas suítes.
- PostgreSQL 18 UTF-8 passou com 946 testes. A repetição focada passou com 75.
- Chromium passou com 12 testes de Admin e 16 de histórico e dashboard. O teste focado de Suporte também passou no build final.
- O guard estrutural, os testes de CI e a governança local passaram. A certificação hospedada é a autoridade para a revisão.
- O Anvil fixado passou quatro testes de compatibilidade, com dez skips. A suíte local de forks parou na inicialização de loopback, onde a checagem de porta livre expirou também no HEAD auditado. O perfil local do Admin usou o servidor de produção e PostgreSQL de loopback sem inicializar o fork, pois suas telas e seus testes exercitam registros e sessões, sem acesso a RPC.
