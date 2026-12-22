// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): where the workspace may bring the account's FloFi wallet back by itself: chosen as before on the product's pages, only
// restored on /approve, never inside a chat. The rule itself is state/account-wallet-restore.test.tsx.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ pathname: '/app' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('next/navigation', () => ({ usePathname: () => f.pathname, useRouter: () => ({ push: () => undefined }) }));
const { ProductWorkspace } = await import('./product-workspace');
const { AccountWalletAutoConnect } = await import('../state/account-wallet-autoconnect');
const { AccountWalletProvisioner } = await import('../state/account-wallet-provisioner');

const elements = (node: ReactNode): ReactElement[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<{ children?: ReactNode }>(node) ? [node, ...elements(node.props.children)] : [];
afterEach(() => { vi.unstubAllGlobals(); });

describe('the account\'s own wallet in the workspace', () => {
  it.each([['/app', false, false, false], ['/app/dashboard', false, false, false], ['/connections', false, false, false], ['/approve', false, true, true], ['/mcp/approve', true, true, true]])(
    '%s: off %s, restore only %s, wallet creation off %s', (pathname, disabled, restoreOnly, provisionerOff) => {
      f.pathname = pathname; vi.stubGlobal('window', { location: { search: '' } });
      const host = new HookHarness(), page = elements(host.render(() => ProductWorkspace({ initialWorkflowId: 'w' })));
      expect(page.filter(element => element.type === AccountWalletAutoConnect).map(element => element.props)).toEqual([{ disabled, restoreOnly }]);
      // Creating a wallet stays off on both approval pages, as before.
      expect(page.filter(element => element.type === AccountWalletProvisioner).map(element => element.props)).toEqual([{ disabled: provisionerOff }]);
      host.unmount();
    });
});
