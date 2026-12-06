// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentProps, ReactElement, SubmitEvent } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createRouterNode } from '../domain/router-authoring';
import { HookHarness } from '../test-utils/hook-harness';

const fixture = vi.hoisted(() => ({
  nodes: [] as SemanticWorkflow['nodes'],
  bridgeNetworkInputs: {} as Record<string, { source: string; destination: string }>,
  propose: vi.fn(),
  dispatch: vi.fn(),
  dismiss: vi.fn(),
  noop: false,
}));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text }) }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: fixture.nodes, revision: 2 } },
  propose: fixture.propose, dispatch: fixture.dispatch, dismissProposal: fixture.dismiss, bridgeNetworkInputs: fixture.bridgeNetworkInputs }) }));
// The edit's preview: a change, or (`noop`) the same workflow, as the editor returns for a step written another way.
vi.mock('../domain/editor', async original => ({ ...await original<typeof import('../domain/editor')>(),
  editorReducer: (state: { workflow: unknown }) => fixture.noop ? { error: null, workflow: state.workflow } : { error: null } }));
vi.mock('../state/capability-store', () => ({ authoringEnvironment: () => 'mainnet', useExecutionEnvironment: () => ({ walletEnvironment: 'mainnet' }) }));
vi.mock('../state/router-store', () => ({ useRouter: () => null }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => null }));
const { RouterForm } = await import('./router-panel');

function render(options: boolean, direct = false) {
  const host = new HookHarness();
  return host.render(() => {
    const form = RouterForm({ nodeId: 'bridge', options, direct }) as ReactElement<ComponentProps<'form'>>;
    return { form, html: renderToStaticMarkup(form) };
  });
}

describe('existing Router form keeps the authored route', () => {
  it.each([true, false])('refuses an unmatched draft pair with options=%s', options => {
    fixture.propose.mockClear();
    fixture.nodes = [createRouterNode('bridge', { source: 'Ethereum', destination: 'Robinhood Chain', token: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'AUTO' })];
    fixture.bridgeNetworkInputs = { bridge: { source: 'Ethereum', destination: 'Solana' } };
    const { form, html } = render(options);
    expect(html).toContain('Choose matching networks');
    expect(html).toContain('Recipient on Robinhood Chain');
    expect(html).not.toContain('Recipient on Arbitrum');
    expect(html).not.toContain('Base → Arbitrum One');
    expect(html).toMatch(/<button type="submit" disabled="">Review bridge change/);
    const preventDefault = vi.fn();
    form.props.onSubmit?.({ preventDefault } as Pick<SubmitEvent<HTMLFormElement>, 'preventDefault'> as SubmitEvent<HTMLFormElement>);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(fixture.propose).not.toHaveBeenCalled();
  });

  it('reviews the selected certified pair when a draft changes to one', () => {
    fixture.propose.mockClear();
    fixture.nodes = [createRouterNode('bridge', { source: 'Ethereum', destination: 'Robinhood Chain', token: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'AUTO' })];
    fixture.bridgeNetworkInputs = { bridge: { source: 'Ethereum', destination: 'Arbitrum' } };
    const { form, html } = render(true);
    expect(html).toContain('Recipient on Arbitrum One');
    expect(html).toContain('<button type="submit">Review bridge change');
    form.props.onSubmit?.({ preventDefault: vi.fn() } as Pick<SubmitEvent<HTMLFormElement>, 'preventDefault'> as SubmitEvent<HTMLFormElement>);
    expect(fixture.propose).toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_ROUTER_BRIDGE', nodeId: 'bridge', input: expect.objectContaining({
      source: 'Ethereum', destination: 'Arbitrum', token: 'USDC', amount: '5',
    }) }));
  });

  // APPV2: in V2's settings a choice applies as it is made; there is no "Review bridge change" and no proposal.
  it('applies the routing at once in V2 settings, with only that setting changed', () => {
    fixture.propose.mockClear(); fixture.dispatch.mockClear();
    fixture.nodes = [createRouterNode('bridge', { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'AUTO' })];
    fixture.bridgeNetworkInputs = { bridge: { source: 'Base', destination: 'Robinhood Chain' } };
    const { form, html } = render(true, true);
    expect(html).not.toContain('Review bridge change');
    const find = (node: unknown): ReactElement<ComponentProps<'select'>> | null => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) { for (const child of node) { const found = find(child); if (found) return found; } return null; }
      const element = node as ReactElement<{ children?: unknown; 'aria-label'?: string }>;
      if (element.type === 'select' && element.props['aria-label'] === 'Cross-chain routing policy') return element as ReactElement<ComponentProps<'select'>>;
      return find(element.props?.children);
    };
    find(form.props.children)!.props.onChange!({ target: { value: 'LIFI' } } as never);
    expect(fixture.propose).not.toHaveBeenCalled();
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_ROUTER_BRIDGE', nodeId: 'bridge', source: 'CANVAS',
      input: expect.objectContaining({ source: 'Base', destination: 'Arbitrum', amount: '5', routing: 'LIFI', slippage: '100' }) }));
  });

  // Final review: the element of the form that takes `prop` (a select's change, the recipient field's commit).
  const withProp = (node: unknown, prop: string, test: (props: Record<string, unknown>) => boolean = () => true): Record<string, unknown> | null => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const child of node) { const found = withProp(child, prop, test); if (found) return found; } return null; }
    const props = (node as { props?: Record<string, unknown> }).props;
    if (props && typeof props[prop] === 'function' && test(props)) return props;
    return withProp(props?.children, prop, test);
  };

  it('final review (BRIDGE-1): a V2 routing choice on a bridge with stricter earlier editing bounds is proposed, never applied at once', () => {
    fixture.propose.mockClear(); fixture.dispatch.mockClear(); fixture.noop = false;
    const bridge = createRouterNode('bridge', { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'AUTO' });
    fixture.nodes = [{ ...bridge, editableBounds: [{ ...bridge.editableBounds[0]!, minimumAmount: '1000000', maximumAmount: '10000000' }] }];
    fixture.bridgeNetworkInputs = {};
    const { form } = render(true, true);
    (withProp(form.props.children, 'onChange', props => props['aria-label'] === 'Cross-chain routing policy')!.onChange as (event: unknown) => void)({ target: { value: 'LIFI' } });
    expect(fixture.dispatch).not.toHaveBeenCalled();
    expect(fixture.propose).toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_ROUTER_BRIDGE', nodeId: 'bridge', input: expect.objectContaining({ routing: 'LIFI' }) }));
  });

  it('final review (BRIDGE-3): a recipient committed as the same step applies nothing and keeps a pending proposal', () => {
    fixture.propose.mockClear(); fixture.dispatch.mockClear(); fixture.dismiss.mockClear(); fixture.noop = true;
    fixture.nodes = [createRouterNode('bridge', { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '5', recipient: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed',
      slippage: '100', routing: 'AUTO' })];
    fixture.bridgeNetworkInputs = {};
    try {
      const { form } = render(true, true);
      (withProp(form.props.children, 'onCommit')!.onCommit as (value: string) => void)('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
      expect(fixture.dispatch).not.toHaveBeenCalled();
      expect(fixture.propose).not.toHaveBeenCalled();
      expect(fixture.dismiss).not.toHaveBeenCalled();
    } finally { fixture.noop = false; }
  });
});
