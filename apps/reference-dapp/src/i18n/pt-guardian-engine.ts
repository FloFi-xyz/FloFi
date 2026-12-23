// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian as the shared automation copy names it (`automations/explain.ts`): its kind, its mode, its outcomes and why something was refused. New keys only. */
export const portugueseGuardianEngine: Readonly<Record<string, string>> = Object.freeze({
  // Kinds and modes
  'Loan Guardian': 'Guardian de empréstimo', 'Pool Guardian': 'Guardian de liquidez', 'Stablecoin Guardian': 'Guardian de stablecoin', 'Yield Guardian': 'Guardian de rendimento', 'Idle balance Guardian': 'Guardian de saldo parado', 'Rewards Guardian': 'Guardian de recompensas',
  'Record only': 'Só registrar', 'Notify me and prepare a workflow': 'Avisar-me e preparar um fluxo',
  // Outcomes
  'Condition met': 'Condição atingida', 'Back to normal': 'Voltou ao normal', 'Stopped: the wallet left your account': 'Parou: a carteira saiu da sua conta', 'Workflow prepared': 'Fluxo preparado',
  'What this Guardian found and its alerts are shown only in the FloFi app.': 'O que este Guardian encontrou e os alertas dele são mostrados só no app do FloFi.',
  // Refusals
  'FloFi cannot prepare that for this position yet. The alert still works.': 'O FloFi ainda não consegue preparar isso para esta posição. O alerta continua funcionando.',
  'This Guardian only alerts. Choose what it should prepare first.': 'Este Guardian só avisa. Escolha antes o que ele deve preparar.', 'This alert is about more than one position. Choose one.': 'Este alerta é sobre mais de uma posição. Escolha uma.',
  'This alert is not about that position.': 'Este alerta não é sobre essa posição.',
  'This protocol does not state that value. Choose another one.': 'Este protocolo não informa esse valor. Escolha outro.', 'This position was liquidated, so there is nothing to prepare.': 'Esta posição foi liquidada, então não há o que preparar.',
  'Your positions could not be read now. Try again in a moment.': 'As suas posições não puderam ser lidas agora. Tente de novo em instantes.', 'FloFi has no lending market for this asset, so there is nothing to compare.': 'O FloFi não tem mercado de empréstimo para este ativo, então não há o que comparar.',
});
