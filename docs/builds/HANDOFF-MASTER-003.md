# HANDOFF: BUILD FLOFI-WALLET-PARITY-MASTER-003

Checkpoint de 2026-12-23, para continuar este build em outra conta. **É trabalho em andamento: nada aqui foi revisado, certificado ou publicado, e nenhum
PR foi aberto.** Este arquivo é só da passagem: apague-o antes de abrir o PR (o relatório final do build é outro, ver "Próximos passos").

## Onde está cada parte

Base de todas: `80134d5` (main com o PR 359).

| Branch | Itens | Estado |
|---|---|---|
| `build/flofi-wallet-parity-master-003` | P01, P02, P07 e este arquivo | é a branch do PR final; as outras quatro entram nela |
| `wip/m3-ui` | P09, P10, P11, P12 | código e testes prontos; falta a checagem no navegador |
| `wip/m3-perf` | P13 | duas correções commitadas, três em WIP; falta medir o depois |
| `wip/m3-evm` | P04, P05, P06 | P04 e P05 prontos; P06 com o servidor escrito e sem testes |
| `wip/m3-recon` | P03, P08 | P03 quase pronto; P08 não começou |

Os arquivos de apoio que só existiam na máquina anterior estão em `docs/builds/handoff-003/`, **somente** em `wip/m3-perf`, `wip/m3-evm` e `wip/m3-recon`. Não leve essa
pasta para a branch do PR.

## Status de P01 a P13

| Item | Status | O que existe | O que falta |
|---|---|---|---|
| P01 SDK da Privy | feito | `@privy-io/react-auth` 3.51.0 → 3.53.1 (commit `8c0ea7c`); `@privy-io/node` 0.36.0 sem mudança | navegador: `auth-wallets` |
| P02 Primeiro lote sem bundler | feito, sem revisão | uma transação EIP-7702 (tipo 4) do próprio endereço, paga em ETH, nas quatro redes | perfis de navegador, revisão, aceite com carteira real |
| P03 Solana sem duplicar | quase pronto | uma regra única de prova (`packages/reference-reconciler/src/solana-absence.ts`) usada por grupos externos, FloFi Wallet, Kora e fluxos de um passo | testes de regressão dos fluxos de um passo, ESLint, mapa de cobertura do arquivo novo |
| P04 Gas da Aave em carteira externa | feito | pedido EIP-1559 com a taxa do bloco e o mesmo máximo (commit `910803a`) | só a integração |
| P05 Taxa de rede no swap da Base | feito | estimativa e máximo no Review, ligados ao manifesto e ao pedido (commits `04fd42e`, `4c4353c`) | só a integração |
| P06 Segundo Review depois da aprovação | servidor escrito | o Review da aprovação também simula e fixa o swap seguinte (`ownerReview.next`) em `server/public-testnet-service.ts` | testes do servidor, tela e store, textos PT/EN, conferir o portão de assinatura da FloFi Wallet |
| P07 Contagem de assinaturas | feito, sem revisão | contagem vem do plano preparado: 1, 2 ou 3 no Editor e em /approve | navegador |
| P08 Operação Circle aberta para sempre | não começou | só a análise (abaixo) | tudo |
| P09 "Outras carteiras" | feito | linha repetida removida (commit `9951e9d`) | captura de tela, `auth-wallets` |
| P10 Logos no chat | feito | marcas locais aprovadas, monograma ou ícone da ação como alternativa (commit `1d3bbab`) | captura de tela |
| P11 "Continuar meu pedido" | feito | alinhado ao campo de mensagem (commit `1c8e840`); teste de navegador escrito e ainda não executado | rodar `copilot-conversation.spec.ts` |
| P12 Frase do ETH nativo e "Ver no plano" | feito | removidos em PT e EN, no texto fixo e no agente (commit `1c8e840`) | navegador |
| P13 Navegação | em andamento | causas achadas, linha de base medida, cinco correções escritas (duas commitadas) | medir o candidato, rodar `product-v2`, revisar o comportamento do Canvas |

## Decisões tomadas

**P01.** 3.53.1 e não a mais nova: a 3.52.0 é a primeira que entrega a lista de autorizações ao assinador; 3.52.1 e 3.52.2 corrigem o estado das carteiras e a
exportação; 3.53.1 corrige a tela de confirmação; a 3.54.0 tinha 5 dias, sem notas de versão, e traz `dompurify`. Há sobrescritas em `pnpm-workspace.yaml` para manter uma
cópia só do viem e o `ws` corrigido. Os testes procuram os módulos do SDK pelo conteúdo, não pelo nome do arquivo.

**P02.**
- Ordem de pagamento: ETH do próprio endereço primeiro. Sem ETH suficiente, Circle em USDC. Sem Circle, a operação pelo bundler. **Muda o padrão do MASTER-002**, em que a Circle
  vinha primeiro no primeiro lote; os dois caminhos antigos continuam.
- Só para Batch Payment da FloFi Wallet, só em endereço sem código. Outra delegação ou um contrato nunca é substituído.
- Delegado único: `Simple7702Account` v0.8 `0xe6cae83bde06e4c305530e199d7217f42808555b`.
- O consentimento é gravado no servidor antes de qualquer assinatura. Depois são duas: a autorização e a transação. Cada uma vale uma vez por preparação.
- A autorização usa o número da transação mais um. Se a rede a ignorar, a transação "dá certo" sem fazer nada: a reconciliação lê o código do endereço e nunca diz que pagou.
- Se os pagamentos falharem na rede, nenhum é feito, mas a atualização do endereço fica. O cartão avisa isso antes.
- Antes de oferecer, o servidor simula o lote com `eth_simulateV1` e o código do delegado. Sem essa resposta, não oferece.
- Na Base o cartão mostra uma estimativa, não "no máximo", porque a taxa L1 não é fixável.
- A taxa da FloFi nunca entra na transação que atualiza o endereço.
- Desligar é opcional: `FLOFI_FIRST_BATCH=off` (documentado em `docs/deploy/`). Sem configurar nada, fica ligado.

**P03.** "Nunca executou" exige três provas da mesma RPC: um bloco final além da validade; a transação ausente numa resposta que cobre esse bloco; e o histórico ainda guardado
desde o início da janela. Falta qualquer uma: nada é decidido e o estado continua recuperável. Se parte de um grupo externo foi executada, esses passos ficam concluídos e só os
outros voltam a ser pedidos.

**P04.** Base, Ethereum e também Arbitrum One cobram o preço "legacy" inteiro (transações públicas em `handoff-003/chain-fee-evidence.txt`). O máximo mostrado e os limites de gas não mudaram.

**P06.** O segundo pedido usa o número seguinte, o mesmo prazo, mínimo e taxas do Review aceito. A validade não aumenta. Se a simulação dos dois pedidos falhar ou o ETH não cobrir os
dois, continua o Review separado de antes.

**P08, análise.** A operação em ETH do MASTER-002 fecha quando um bloco final passa do prazo dela; a da Circle não tem essa regra e deixa a execução aberta. O caminho a verificar é usar o
prazo que a permissão ou a operação carregam, o nonce no EntryPoint e a ausência do evento, sempre a partir de um bloco final, e só então dizer "nunca executou". Nunca reenviar.
Comece por `user-funded/circle-gas.ts`, `user-funded/groups.ts` (`reconcileEvmGroup`) e `user-funded/first-use.ts`, que já tem a regra equivalente.

**P13, causas.**
1. O shell inteiro era remontado a cada passagem entre conversa, Canvas e páginas (provedores só existiam em volta do Editor).
2. O Next executa as Server Actions uma por vez: a abertura de `/app` fazia 23, e a página seguinte esperava a fila.
3. Sete dessas ações consultavam ensaios locais que o servidor hospedado não executa.
4. Cada link esperava uma ida ao servidor que não traz nada (`prefetch` nos links do próprio shell).
5. Portfólio, Agentes e Automações apagavam a tela a cada volta (agora guardam a última leitura por identidade, em memória).

## Linha de base da navegação (P13)

Mediana de 5 amostras, computador, 120 ms de latência, build de produção de `80134d5`. As outras três condições e o medidor estão em `handoff-003/` na `wip/m3-perf`.
**Ainda não há número do "depois": não anuncie ganho.**

| Medida | Antes |
|---|---|
| `/app` do zero: carteira visível | 4190 ms |
| `/app` do zero: Server Actions, fim da última | 23, 4729 ms |
| Portfólio, depois de tudo carregado | 490 ms |
| Agentes, na segunda visita | 455 ms, com 281 ms de tela de carregamento |
| Portfólio clicado logo na abertura | 2864 ms |
| Agentes clicado logo na abertura | 2834 ms |
| Conversa → Canvas, shell mantido | 0 de 5 |

## Testes

### Passaram

| Branch | O quê | Resultado |
|---|---|---|
| principal | verificação de tipos | limpa |
| principal | unitários afetados (compilador, user-funded, workflow-runs, editor, componentes, carteira, contas, domínio, i18n, app, delegation) | 8062 de 8064; as 2 falhas passaram depois, rodadas sozinhas (uma era do teste novo, já corrigido; a outra, falta de memória) |
| principal | PostgreSQL: `flofi-wallet-batch-run`, `first-use-run`, `user-funded-run`, `editor-run` e o cartão de consentimento | 44 de 44 |
| principal | prova em EVM real local (anvil, regras de Ethereum e de Base, contrato verdadeiro) | paga e atualiza numa transação; o segundo lote é comum; autorização ignorada nunca conta como paga; falha não paga ninguém |
| principal | leitura das quatro redes, sem enviar nada | delegado e EntryPoint v0.8 existem; simulação e estimativa com autorização real funcionam nas quatro |
| principal | política de dependências (P01) | 609 pacotes, 0 avisos |
| `wip/m3-ui` | tipos, ESLint e unitários dos arquivos alterados | limpos, segundo o próprio trabalho; não repetidos por mim |
| `wip/m3-perf` | tipos; testes das correções 3 e 4 | limpos, segundo o próprio trabalho |
| `wip/m3-evm` | testes de P04 e P05 | passaram, segundo o próprio trabalho |
| `wip/m3-recon` | tipos; suítes Solana em PostgreSQL | limpos; 39 de 39 |

### Faltam ou falham

- **`wip/m3-evm` tem 1 erro de tipo**, do P06 em andamento: `src/server/arbitrum-runtime.test.ts(823,66): error TS2304: Cannot find name 'ARBITRUM_LIQUIDITY_RPC_METHODS'.`
- `wip/m3-evm`: nenhum teste do P06 (reuso, e cada mudança que ainda exige novo Review).
- **`wip/m3-recon` não tem as mudanças de dois arquivos de teste** (`server/jupiter-perps-service.test.ts` e `packages/reference-compiler/test/jupiter-perps-replay.ts`): o scan de segredos os bloqueou. O
  motivo são dois endereços públicos da Solana que já estão na main, em campos que a regra lê como chave de API (`apiSigner`, `REAL_API_SIGNER`, `TEST_API_SIGNER_ADDRESS`); o scan lê o arquivo inteiro quando
  ele muda. A regra não foi alterada nem pulada. As mudanças estão em `docs/builds/handoff-003/pending-jupiter-perps-tests.patch`; sem elas, os testes de Jupiter Perps dessa branch devem falhar.
  **Decisão pendente:** o CircleCI usa o mesmo scan, então o PR também seria bloqueado. Ou o dono aprova uma exceção exata para esses dois endereços em `scripts/gitleaks.toml`, ou o simulador muda sem tocar nesses arquivos.
- `wip/m3-recon`: testes de regressão dos fluxos de um passo; `solana-absence.ts` ainda não está em `docs/engineering/coverage.json`, então `agent_guard.py check` deve falhar ali.
- `wip/m3-perf`: `revisits.test.tsx` e o `product-v2.spec.ts` alterado não foram rodados até o fim; o arquivo novo de teste precisa entrar no mapa de cobertura.
- Nenhum perfil de navegador foi rodado neste build. Rodar uma vez, depois de integrar: `product-v2`, `copilot`, `auth-wallets`, `canvas-workflow-ux` e os que o `agent_guard.py impact` indicar.
- ESLint da branch principal; as outras suítes PostgreSQL de user-funded, workflow-runs e editor (foram interrompidas).
- Revisão dos especialistas, CircleCI, aceite com carteira real.

## Como montar o ambiente

Node 24.21.0 e pnpm 11.22.0. Os testes de PostgreSQL usam um servidor local descartável; nada fala com produção.

```bash
git fetch origin build/flofi-wallet-parity-master-003 wip/m3-ui wip/m3-perf wip/m3-evm wip/m3-recon
git checkout build/flofi-wallet-parity-master-003
pnpm install --frozen-lockfile
pnpm turbo run build --filter='./packages/*'
```

Ferramentas presas por versão (fora do repositório):

```bash
python3 scripts/bootstrap-gitleaks.py <pasta>
python3 scripts/bootstrap-anvil.py <pasta>/foundry-v1.8.3
```

PostgreSQL 16 local e variáveis:

```bash
install -d -o postgres /var/lib/postgresql/flofi-test
su postgres -c "/usr/lib/postgresql/16/bin/initdb -D /var/lib/postgresql/flofi-test -U flofi --auth=trust"
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/flofi-test -l /var/lib/postgresql/flofi-test.log -o '-p 5432 -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=400 -c unix_socket_directories=/tmp' start"
```

```bash
export PATH=<pasta do gitleaks>:$PATH GRYLOO_ANVIL_BIN=<pasta>/foundry-v1.8.3/anvil TEST_DATABASE_URL=postgres://flofi@127.0.0.1:5432/postgres
```

Rodar testes (a partir da raiz; de dentro do app, os testes de rede de teste falham com `TEST_NETWORK_NOT_AVAILABLE`):

```bash
npx vitest run <arquivos> --maxWorkers=2 --testTimeout=30000
```

```bash
npx vitest run <arquivos .pg.test.ts> --maxWorkers=2 --testTimeout=120000 --hookTimeout=120000
```

```bash
node scripts/guarded-release-browser.mjs profile product-v2
```

Uma verificação de tipos usa cerca de 3 GB: com 16 GB, não rode várias ao mesmo tempo. Um perfil de navegador por vez (portas fixas). O navegador vem de `BUILD002_BROWSER_CACHE`.

Antes de cada commit, com o scan decidindo de verdade (nunca passe a saída por `tail`: ele esconde a falha):

```bash
git add -A && if python3 scripts/secret_scan.py --staged; then git commit; fi
```

## Próximos passos

1. **P06**: corrigir o erro de tipo; testar o reuso e cada mudança que invalida (preço, rota, valor, tolerância, destinatário, taxa, payload, prazo, nonce); ajustar store, tela e textos; conferir
   `server/managed-signing.ts` para que a FloFi Wallet assine o segundo pedido pelo mesmo Review.
2. **P03**: resolver os dois arquivos bloqueados pelo scan (acima), terminar os testes de um passo, ESLint e o mapa de cobertura.
3. **P08**: implementar a partir da análise acima, em `wip/m3-recon`. Não mexer em `ownBatchAccount`, `batchesForItself`, `prepareWalletBatch` nem no ramo de pagamento de `prepareGroup`: são do P02.
4. **P13**: revisar o comportamento do Canvas (o efeito que o abria ao chegar de outra página saiu; quem precisa dele aberto deve abri-lo), rodar os testes, medir o candidato nas mesmas
   quatro condições e relatar só o que foi medido.
5. **P09 a P12**: checagem no navegador, em computador e celular, PT e EN.
6. **Integrar** na branch principal, nesta ordem: `wip/m3-evm`, `wip/m3-recon`, `wip/m3-ui`, `wip/m3-perf`, sem levar `docs/builds/handoff-003/`. Conflitos esperados: `user-funded/groups.ts`,
   `workflow-runs/service.ts`, `components/editor-workflow-run.tsx`, `components/workflow-run-panel.tsx`, `server/managed-signing.ts`, `components/app-shell.tsx`, `i18n/pt-user-funded.ts`, `coverage.json`. Refazer
   `COVERAGE.md` com `python3 scripts/agent_guard.py report > docs/engineering/COVERAGE.md`.
7. Tipos, ESLint, `agent_guard.py check`, testes afetados e perfis de navegador, uma vez.
8. **Relatório** em `docs/builds/BUILD-FLOFI-WALLET-PARITY-MASTER-003.md`: matriz de capacidades, limites dos provedores, melhorias de reconciliação, medições, configuração do dono, aceite ao vivo,
   achados fora do escopo. Apagar este arquivo.
9. Uma rodada de revisão com os revisores que `python3 scripts/agent_guard.py impact --base origin/main` pedir (no máximo três, em paralelo, só leitura). Incluir `flofi-workflow` e `flofi-security`.
10. Um push e **um único PR** (no máximo 15 linhas de resumo). Acompanhar o CircleCI. **Sem merge e sem deploy sem aprovação explícita do dono.**

## Regras que continuam valendo

- `AGENTS.md`: nunca fazer merge, deploy ou mudar configuração hospedada; nunca pular ou enfraquecer teste; uma só repetição de jobs no mesmo SHA, só para falha passageira comprovada.
- A autorização de push de 2026-12-23 valeu para este checkpoint, nestas cinco branches.
- O dono respondeu "Agora não" a um PR separado para estabilizar o teste `market-monitoring` (CG-009, `certification-browser-2`). Se falhar de novo, relatar como não relacionado.
- Nenhuma transação real foi feita. O aceite com carteira real depende do dono.
- Configuração do dono já relatada antes e ainda aberta: `FLOFI_CHANNEL_SUPPORT_CONTACT`, `telegram-set-commands`, migração 0048 e a repetição do job que falhou na main.

## Achados fora do escopo, não alterados

- Uma API antiga ainda no ar durante o deploy não sabe ler uma transação tipo 4 gravada pela web nova: esse lote não é enviado e fecha pelo prazo.
- Um pool de RPC que mistura nós com e sem histórico não é distinguido pela prova do P03 (tratado como um provedor só).
- Os achados do MASTER-002 que não são P01 a P13 continuam como estão naquele relatório.

## Especificação completa do build

Texto do dono, sem alterações.

````text
BUILD: FLOFI-WALLET-PARITY-MASTER-003
REPOSITORY: FloFi-xyz/FloFi
BRANCH: build/flofi-wallet-parity-master-003
BASE: Latest origin/main, including PR #359
REASONING EFFORT: Maximum

AUTHORIZED SCOPE: P01–P13 ONLY.

Use specialized parallel agents where appropriate,
with coordinated file ownership and one final PR.

Read the MASTER-001 and MASTER-002 implementation
reports before modifying execution paths.

Preserve all previously delivered functionality.

==================================================
P01 — CONTROLLED PRIVY SDK UPGRADE
==================================================

- Upgrade the currently installed Privy SDK to a
  compatible stable version supporting EIP-7702
  authorization-list transaction signing.
- Evaluate version 3.52.0 or later against official
  documentation and actual package behavior.
- Select the appropriate compatible version.
- Update required related dependencies only.
- Preserve existing authentication, wallet provisioning,
  wallet recovery, import and account ownership.
- Preserve existing wallet addresses and balances.
- Preserve EVM, Solana, Bitcoin and Cloak boundaries.
- Preserve explicit transaction review and consent.
- Verify compatibility with existing managed-signing
  adapters and provider abstractions.

Do not introduce a new custody model.

The Privy SDK upgrade and strictly necessary related
dependency changes are explicitly authorized.

==================================================
P02 — FIRST EVM BATCH WITHOUT BUNDLER
==================================================

- Implement first-use EIP-7702 batching from ordinary
  Privy wallet addresses when supported by the SDK
  and target network.
- Enable compatible first-use Batch Payments on Base,
  Arbitrum One, Ethereum and Robinhood Chain.
- Eliminate the bundler requirement where direct
  user-funded execution is safely supported.
- Bind authorization lists, delegation targets,
  transaction nonces and exact reviewed calls.
- Preserve explicit user consent to account upgrades.
- Preserve existing Circle and ERC-4337 fallback paths.
- Preserve existing address identity.
- Never silently install or replace a delegation.
- Never claim support on a network without verifying
  the required contracts and capabilities.
- Do not use blind signing as a workaround.

No new contract deployments.
No new bundler subscriptions.
No additional gas sponsorship expenses.

==================================================
P03 — SOLANA DUPLICATE EXECUTION PREVENTION
==================================================

MASTER-002 reported that expired multi-transaction
Solana groups from external wallets may be recreated
without sufficient proof that the original transactions
were never included.

Correct this financial safety issue.

- Apply safe reconciliation to external and Privy
  wallet execution paths.
- Preserve transaction signatures and submission records.
- Handle partial completion and blockhash expiration.
- Never recreate an ambiguous transaction solely
  because a timeout or expiration occurred.
- Require sufficient chain evidence before authorizing
  a replacement that could duplicate payments.
- Keep uncertain transactions in a recoverable state.
- Preserve completed steps.
- Never silently resend a transaction.
- Preserve existing Cloak execution boundaries.

Add targeted regression coverage within existing CI.

==================================================
P04 — AAVE EXTERNAL WALLET GAS CORRECTION
==================================================

- Investigate the existing legacy gas-price requests
  for external-wallet Aave transactions.
- Verify the reported excessive gas-price behavior
  on Base and Ethereum.
- Use appropriate network fee estimation and supported
  transaction formats.
- Preserve accurate maximum fee disclosure.
- Preserve external-wallet compatibility.
- Do not underfund transactions or reduce required gas
  limits merely to display lower estimated costs.

==================================================
P05 — BASE SWAP NETWORK FEE VISIBILITY
==================================================

- Fix missing network fee information in Base swap Review.
- Include the fee estimate in the existing reviewed
  execution payload.
- Ensure displayed fees match the transaction presented
  for wallet authorization.
- Distinguish estimated, maximum and actual fees.
- Preserve platform-fee calculations.
- Never display fabricated or unsupported fee estimates.

==================================================
P06 — REDUNDANT EXECUTION REVIEWS
==================================================

- Investigate redundant second Review requests after
  token approval on Arbitrum One and Ethereum swaps.
- Reuse the existing Review where its authorization
  and quote remain valid.
- Require a new Review when price, route, amount,
  slippage, recipient, fees or authorized payload change.
- Preserve all expiry and security guarantees.
- Do not extend quote validity arbitrarily.
- Do not bypass required wallet confirmations.
- Preserve existing explicit submission actions.

==================================================
P07 — SIGNATURE COUNT ACCURACY
==================================================

- Correct inaccurate wallet-confirmation counts.
- Cover Circle Batch Payments that require an initial
  account upgrade.
- Ensure Editor and Execute display the actual expected
  number of signatures and confirmations.
- Derive counts from the real execution plan.
- Do not hardcode a fixed number.
- Preserve accurate distinctions between sequential
  and atomic transactions.

==================================================
P08 — CIRCLE EXECUTION RECONCILIATION
==================================================

- Investigate Circle operations that remain open
  indefinitely when never included on-chain.
- Implement safe reconciliation and recovery.
- Preserve transaction and operation identifiers.
- Require adequate evidence before declaring that
  an operation never executed.
- Handle delayed inclusion and uncertain outcomes safely.
- Never automatically resubmit an ambiguous operation.
- Keep execution status consistent across Chat, Canvas,
  Execute, history and Telegram.

==================================================
P09 — LOGIN CARD SIMPLIFICATION
==================================================

Observed issue:

"Carteira do navegador" and "Outras carteiras"
currently provide the same wallet connection experience.

Required:

- Remove the redundant "Outras carteiras" entry.
- Keep the existing browser/external-wallet entry.
- Preserve access to every currently supported
  external wallet and connection method.
- If the remaining label or wallet examples need
  adjustment, accurately represent the available options.
- Preserve the email/Google wallet creation entry.
- Preserve existing Apple authentication where supported.
- Preserve desktop and mobile wallet connections.
- Preserve WalletConnect and mobile wallet handoffs.
- Preserve the existing direct-login-to-chat behavior.

Remove only the redundant entry.
Do not remove actual wallet capabilities.
Do not redesign the login page.

==================================================
P10 — PROTOCOL AND ROUTER LOGOS IN CHAT
==================================================

Improve the visual presentation of financial actions
added to a conversation or workflow.

Required:

- Display the actual protocol or router logo beside
  each structured financial action in the chat.
- Examples include Uniswap, Jupiter, Relay, Across,
  Mayan, Aave, Kamino and other existing integrations.
- Reuse the existing protocol logo registry and
  locally available approved assets.
- Keep logos compact and aligned with action text.
- Apply consistent sizing and spacing.
- Support swaps, bridges, lending and liquidity actions
  wherever the actual provider is known.
- Update the displayed provider when the selected
  route changes.
- Use an appropriate generic fallback when the
  provider is unknown.
- Never invent a selected protocol before it is resolved.
- Preserve readable text and accessibility.
- Preserve desktop, mobile, light and dark themes.

Avoid unnecessary remote image requests.
Do not introduce new external image dependencies.
Do not redesign the conversation interface.

==================================================
P11 — PENDING REQUEST BUTTON ALIGNMENT
==================================================

Observed production issue:

"Continuar meu pedido" and "Descartar pedido"
are displaced to the left of the conversation composer,
outside the normal message-content alignment.

Required:

- Align both buttons within the existing conversation
  content/composer width.
- Align their starting edge with the message input.
- Preserve appropriate spacing between the buttons
  and the composer.
- Maintain consistent button height and visual hierarchy.
- Ensure responsive wrapping on smaller screens.
- Prevent overlap with the sidebar and other controls.
- Preserve pending-request continuation and dismissal.
- Preserve existing cancellation persistence.
- Do not reintroduce duplicated pending-request controls.

No unrelated composer redesign.

==================================================
P12 — REMOVE REDUNDANT CHAT COPY AND LINKS
==================================================

Remove the recurring explanatory message:

"Este swap usa o próprio ETH nativo (não WETH):
a FloFi o envia junto com o swap, ou o roteador
paga você em ETH nativo."

Also remove equivalent English and Portuguese variants
of this unnecessary routine swap explanation.

Required:

- Remove this redundant explanatory copy at its source.
- Prevent both deterministic and agent-generated replies
  from automatically repeating it.
- Preserve native ETH and WETH handling internally.
- Preserve accurate asset identity and execution behavior.
- Preserve genuinely necessary financial warnings.

Remove the redundant link:

"Ver no plano" / "View in plan"

when the same workflow already has an accessible
"Editar no canvas" / "Edit in Canvas" action below it.

- Preserve the existing Edit in Canvas functionality.
- Preserve workflow navigation and accessibility.
- Do not remove essential execution or review controls.
- Keep regular chat replies concise.

==================================================
P13 — NAVIGATION PERFORMANCE AND UI STABILITY
==================================================

Observed production regression:

Navigating between FloFi pages feels slow again,
with noticeable lag, visual reframing, unnecessary
loading states and repeated rendering.

Investigate the actual causes across:

- Initial /app access.
- New conversations and Recents.
- Saved plans.
- Automations.
- Agents.
- Portfolio.
- Credentials.
- Chat and Canvas transitions.
- Account and wallet switching.

Required:

- Identify unnecessary full-page reloads.
- Identify repeated app-shell remounts.
- Identify duplicated authentication, wallet and
  account initialization requests.
- Identify unnecessary data fetching and polling.
- Identify avoidable React rerenders.
- Preserve stable navigation, sidebar and wallet state.
- Reuse existing valid account-scoped cached data.
- Deduplicate concurrent identical requests.
- Avoid serial requests where independent reads can
  execute concurrently.
- Avoid blank screens and repeated loading flashes.
- Prevent unnecessary layout shifts.
- Preserve current content while refreshing where safe.
- Fetch expensive page-specific data only when needed.
- Ensure responsive navigation on desktop and mobile.
- Preserve stale-data indicators where necessary.

Do not sacrifice financial data freshness,
account isolation, ownership, authentication,
privacy or transaction correctness for performance.

Measure and report the affected navigation paths
using existing instrumentation and test profiles.

Do not invent performance improvement percentages.
Do not introduce a new analytics platform.
Do not perform an unrelated architecture rewrite.

==================================================
REGRESSION AND SECURITY REQUIREMENTS
==================================================

Preserve:

- All MASTER-001 and MASTER-002 functionality.
- PRODUCT-FIX-010 corrections.
- Privy and external-wallet authentication.
- Account-level Telegram linking.
- Telegram command menu and support contact.
- Automation creation and editing.
- Database schema 48.
- Bitcoin safety boundaries.
- Cloak privacy and signing boundaries.
- Nora and all current integrations.
- Existing fee policy.
- Canvas and conversation continuity.
- Transaction review and explicit user consent.
- Mainnet-only public financial operations.

No mock data in the production product.
No artificial monetary caps.
No automatic financial execution.
No unauthorized live financial transactions.

==================================================
STRICT SCOPE LOCK — MANDATORY
==================================================

Authorized scope: P01–P13 ONLY.

Explicitly excluded:

- QUANT-INTELLIGENCE implementation.
- DefiLlama integration.
- New protocols or blockchain networks.
- Automatic recurring financial execution.
- Reactivation of retired delegated execution.
- Unrelated CI optimization.
- Unrelated dependency upgrades.
- Portfolio E2E expansion.
- Opportunistic fixes or refactoring.
- New infrastructure or paid services.
- Unauthorized database migrations.
- Production or staging configuration changes.

Add only targeted regression coverage required by
P01–P13 within existing CI profiles.

Use the existing mandatory CircleCI certification.
No additional pre-certification validation campaigns.
No additional certification pipelines.

Do not weaken or disable existing tests.

Fix CI failures directly attributable to P01–P13.

Report unrelated failures without modifying them.

If an item requires work outside the authorized scope,
document the blocker and request owner approval.

Continue the remaining authorized items independently.

Deliver exactly ONE PR.

Do not merge or deploy without explicit owner approval.

==================================================
FINAL DELIVERY REPORT
==================================================

Provide:

1. PR number and commit SHA.
2. Implementation status of P01–P13.
3. Previous and new Privy SDK versions.
4. Final wallet capability matrix.
5. Remaining provider limitations.
6. Financial reconciliation safety improvements.
7. Navigation performance findings and measured results.
8. Required owner-side configuration, if any.
9. CircleCI certification results.
10. Out-of-scope findings, reported but not modified.

Do not expand the scope without explicit authorization.
````
