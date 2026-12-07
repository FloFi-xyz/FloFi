// SPDX-License-Identifier: AGPL-3.0-only
// V2-QA-013: the Saved Plans verification's Refresh reads the refused library again through the page's own refresh (not only the proof), and is
// inert while the wallet's server session is still being read. Called as a plain function: the locale and the proof control are stubbed here.
import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text }) }));
vi.mock('./wallet-proof', () => ({ WalletProof: () => null }));
import { WorkflowVerification } from './saved-workflows';

const account = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
type Proof = Parameters<typeof WorkflowVerification>[0]['proof'];
const proof = (patch: Partial<Proof>) => ({ proven: null, checking: false, busy: false, error: null, connected: account, wallet: null,
  proveEvm: vi.fn(), proveSolana: vi.fn(), refresh: vi.fn(), ...patch }) as Proof;
const button = (value: Proof, onRefresh?: () => void) => {
  const tree = WorkflowVerification({ namespace: 'solana', account, proof: value, ...onRefresh ? { onRefresh } : {} }) as ReactElement<{ children: unknown[] }>;
  return (tree.props.children as (ReactElement<{ onClick?: () => void; disabled?: boolean }> | false | null)[]).find(child => child && child.type === 'button') || null;
};
describe('V2-QA-013 WorkflowVerification Refresh', () => {
  it('with a valid proof, Refresh reads the library again through the page refresh', () => {
    const onRefresh = vi.fn(), value = proof({ proven: account }), refresh = button(value, onRefresh)!;
    expect(refresh.props.disabled).toBe(false);
    refresh.props.onClick!();
    expect(onRefresh).toHaveBeenCalledOnce(); expect(value.refresh).not.toHaveBeenCalled();
    // Without a page refresh (another host of the component), the proof alone is read again, as before.
    const alone = proof({ proven: account }); button(alone)!.props.onClick!(); expect(alone.refresh).toHaveBeenCalledOnce();
  });
  it('while the session is read, Refresh is shown disabled and no proof control is offered', () => {
    expect(button(proof({ checking: true }), vi.fn())!.props.disabled).toBe(true);
    expect(button(proof({}), vi.fn())).toBeNull();
  });
});
