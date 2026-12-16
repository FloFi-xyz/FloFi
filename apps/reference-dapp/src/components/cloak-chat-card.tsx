// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-004 C01/C02: a Cloak operation inside the chat, end to end without Canvas. It is the Portfolio's own composer, Review
// and holdings, on the same unlocked account. copilot-panel.tsx loads this module only where FLOFI_CLOAK_REVISION is compiled in.
import { useJupiter } from '../state/jupiter-store';
import { useCloak } from '../privacy/holder';
import type { CloakSeed } from '../domain/cloak-intent';
import { BatchComposer, OperationComposer, PrivateHoldings, UnlockButton, disclosure, useCloakEligibility } from '../appv2/private-balance';

export function CloakChatCard({ seed, language }: { seed: CloakSeed; language: 'EN' | 'PT' }) {
  const pt = language === 'PT', { session } = useJupiter(), address = session?.account.address ?? null;
  const eligible = useCloakEligibility(address), cloak = useCloak();
  if (!eligible) return <p className="copilot-notes">{pt
    ? 'Conecte uma carteira Solana compatível (que assine mensagens e transações) e entre no FloFi para usar o Cloak. A FloFi Wallet ainda não é compatível.'
    : 'Connect a compatible Solana wallet (one that signs messages and transactions) and sign in to FloFi to use Cloak. FloFi Wallet is not compatible yet.'}</p>;
  const unlocked = cloak.status === 'ready' || cloak.status === 'refreshing';
  return <div className="conversation-review" aria-label={pt ? 'Operação privada' : 'Private operation'}>
    {seed.kind !== 'balance' && seed.kind !== 'batch' && <p className="copilot-notes">{disclosure(seed.kind, pt)}</p>}
    {!unlocked ? <><p className="copilot-notes">{pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.'
      : 'Unlock the private account: the wallet signs the same message twice. No funds move.'}</p><UnlockButton language={language} unlock={eligible.unlock}/></>
      : seed.kind === 'balance' ? cloak.scan && <PrivateHoldings balance={cloak.scan} language={language}/>
      : seed.kind === 'batch' ? <BatchComposer language={language} initialLines={seed.lines ?? ''}/>
      : cloak.address && <OperationComposer language={language} wallet={cloak.address}
        initial={{ kind: seed.kind, ...seed.asset ? { asset: seed.asset } : {}, ...seed.amount ? { amount: seed.amount } : {},
          ...seed.recipient ? { recipient: seed.recipient } : seed.kind === 'withdraw' ? { recipient: cloak.address } : {}, ...seed.output ? { output: seed.output } : {} }}/>}
  </div>;
}
