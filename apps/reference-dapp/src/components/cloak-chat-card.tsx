// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-004 C01/C02: a Cloak operation inside the chat, end to end without Canvas. It is the Portfolio's own composer, Review
// and holdings, on the same unlocked account. copilot-panel.tsx loads this module only where FLOFI_CLOAK_REVISION is compiled in.
import { PrivateSteps } from './cloak-workflow';
import { useJupiter } from '../state/jupiter-store';
import { useCloak } from '../privacy/holder';
import { useState } from 'react';
import { copilotAgent } from '../app/copilot-action';
import { privateAgentQuestion, type CloakSeed } from '../domain/cloak-intent';
import { BatchComposer, CloakFailure, OperationComposer, PrivateHoldings, UnlockButton, disclosure, notEligible, useCloakEligibility } from '../appv2/private-balance';
import { refreshCloak } from '../privacy/holder';

export function CloakChatCard({ seed, language }: { seed: CloakSeed; language: 'EN' | 'PT' }) {
  const pt = language === 'PT', { session } = useJupiter(), address = session?.account.address ?? null;
  const prompt = privateAgentQuestion(seed, language);
  const [question,setQuestion] = useState('');
  async function clarify() {
    if (!prompt) return;
    const questions: Record<string,string> = {
      AMOUNT: pt ? 'Qual é o valor?' : 'What amount?',
      ASSET: pt ? 'Qual ativo, SOL, USDC ou USDT?' : 'Which asset, SOL, USDC or USDT?',
      PAYEES: pt ? 'Insira os destinatários e valores no cartão.' : 'Enter recipients and amounts in the card.',
      RECIPIENT: pt ? 'Qual é o endereço Cloak do destinatário?' : 'What is the recipient’s Cloak address?',
      SCHEDULE: pt ? 'Escolha a frequência e a hora no cartão.' : 'Choose the frequency and time in the card.',
      NEXT_STEP: pt ? 'Qual valor será usado na etapa seguinte?' : 'How much should the next step use?',
    };
    const result = await copilotAgent(prompt.request).catch(() => null);
    const code = result?.ok && !result.intent && !result.lifecycle ? result.text.trim() : '';
    setQuestion(questions[prompt.missing.includes(code) ? code : prompt.missing[0]!]!);
  }
  const eligible = useCloakEligibility(address), cloak = useCloak();
  if (!eligible) return <p className="copilot-notes">{notEligible(pt)}</p>;
  const unlocked = cloak.status === 'ready' || cloak.status === 'refreshing';
  return <div className="conversation-review" role="group" aria-label={pt ? 'Operação privada' : 'Private operation'}>
    {prompt && <details><summary>{pt ? 'Ajuda do assistente' : 'Assistant help'}</summary>
      <p>{pt ? 'Permitir que o assistente veja só o tipo de operação e quais campos faltam? Valores e endereços não são compartilhados.' : 'Let the assistant see only the operation type and which fields are missing? Amounts and addresses are not shared.'}</p>
      <button type="button" className="ux-link" onClick={() => void clarify()}>{pt ? 'Permitir uma vez' : 'Allow once'}</button>
      <span role="status">{question}</span></details>}
    {!unlocked && seed.kind !== 'balance' && seed.kind !== 'batch' && <p className="copilot-notes">{disclosure(seed.kind, pt)}</p>}
    {/* BUILD-PRIVACY-009 P01/P05: the chat shows what stopped, as Portfolio does; Refresh retries the read without new signatures. */}
    {(cloak.status === 'failed' || unlocked && !cloak.scan && cloak.code) && <CloakFailure code={cloak.code} language={language}/>}
    {/* The outcome messages say "Refresh checks again": the control is here whenever the account is unlocked. */}
    {unlocked && <button type="button" className="ux-link" disabled={cloak.status === 'refreshing'} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>}
    {unlocked && cloak.status === 'refreshing' && !cloak.scan && <p role="status" className="copilot-notes">{pt ? 'Verificando seu saldo privado…' : 'Checking your private balance…'}</p>}
    {!unlocked ? <><p className="copilot-notes">{pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.'
      : 'Unlock the private account: the wallet signs the same message twice. No funds move.'}</p><UnlockButton language={language} unlock={eligible.unlock}/></>
      : seed.kind === 'balance' ? cloak.scan && <PrivateHoldings balance={cloak.scan} language={language}/>
      : !cloak.scan ? null
      : seed.next && cloak.address ? <PrivateSteps seed={seed} wallet={cloak.address} language={language}/>
      : seed.kind === 'batch' ? <BatchComposer language={language} expanded initialEqual={seed.amount ?? ''} scheduleOnly={!!seed.scheduled} frequency={seed.frequency} initialAsset={seed.asset ?? 'USDC'} initialLines={seed.lines ?? ''}/>
      : cloak.address && <OperationComposer language={language} wallet={cloak.address}
        initial={{ kind: seed.kind, scheduled: !!seed.scheduled, ...seed.frequency ? { frequency: seed.frequency } : {}, ...seed.asset ? { asset: seed.asset } : {}, ...seed.amount ? { amount: seed.amount } : {},
          ...seed.recipient ? { recipient: seed.recipient } : seed.kind === 'withdraw' ? { recipient: cloak.address } : {}, ...seed.output ? { output: seed.output } : {} }}/>}
  </div>;
}
