# FloFi UX copy

Write for someone deciding what to do next. Use calm, direct English and
Brazilian Portuguese. Name the action, its object and any consequence. Keep
one message per context. Remove instructions that restate the button, subtitles
that echo the heading and success notices that add nothing to a visible result.
Announce state changes once to assistive technology.

## Working vocabulary

| English | PT-BR |
| --- | --- |
| Flow / step | Fluxo / passo (etapa em mensagens de execução) |
| Swap | Troca |
| Transfer between networks | Transferência entre redes |
| Network fee | Taxa de rede |
| Maximum price variation (slippage) | Variação máxima de preço (slippage) |
| Remaining balance | Saldo restante |
| Verification pending | Verificação pendente |
| Outcome unconfirmed | Resultado ainda não confirmado |
| Mainnet / simulated | Rede principal / simulado |

Use status for progress and availability for disabled features. Name the service
when its identity matters. Keep protocol names, contract addresses, symbols,
native and wrapped assets distinct. Gas units differ from fees. Keep basis
points unless a tested calculation supplies a percentage.

## In context

- Chat asks for the missing fact. Skip AI introductions, process narration
  and repeats of visible cards. Give a full answer to requests for analysis.
  “FloFi could not build this strategy yet. Try describing it differently or
  start manually.” becomes “FloFi couldn’t prepare this plan.” when the next
  line already offers both actions.
- Canvas shows action, asset, amount, network and state. Replace “Add and
  combine available actions to build your workflow.” with “Combine actions
  in the order you want.” Keep Chat and Canvas usable independently.
- Errors state what happened, impact and one safe next action. Use “A cotação
  expirou” beside “Atualizar cotação”. Keep diagnostics in support tools.
  Distinguish pending signature, submission, processing, partial completion,
  failure and recovery. An unconfirmed result warrants verification. Never
  imply failure, non-submission or safe retry without evidence.
- Notifications identify the event and any decision. Keep one Telegram
  connection action in each independent context. Avoid toast and inline echoes.
- Before Review and signing, show real funds versus simulation, amounts and
  minimums, recipients, routes, fees by party, price impact, slippage, expiry,
  permissions, limits, automation risk, irreversibility and refund or recovery
  conditions as applicable. Keep material terms visible. Expand optional
  explanations. Preserve legal disclosures, privacy, retention and consent.

## PR review

Aim for 1–3 words per button, 6 per heading, 15 per hint, 25 per tooltip,
12 per success notice, 30 per error and 5 per status. Never truncate to fit.
Meaning, financial precision and accessibility take precedence. Check both
languages, mobile wrapping, focus, accessible names and live feedback.

Run `python3 scripts/ux_copy_guard.py "$(git merge-base origin/main HEAD)"`. Governance checks changed
single-line PT catalog pairs and literal UI translation calls. Empty translations,
placeholder mismatches and isolated known infrastructure codes block. Technical
terms, adjacent repeated sentences and length need judgment. Existing catalog
tests check key coverage. Review dynamic and multiline text, analytics, cross-card
duplicates, technical exceptions and equivalent meaning by hand.
