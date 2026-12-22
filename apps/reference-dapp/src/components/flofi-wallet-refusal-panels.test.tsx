// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P05: when FloFi Wallet refuses a reviewed Aave or Router request, the panel says that wallet's own reason (in the reader's language), never the
 * generic "needs attention". The stores and the wallet are doubles: only the panels' wording is under test.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../i18n/translate';
import { floFiWalletMessage } from '../wallet/flofi-signing';

const f = vi.hoisted(() => ({ error: null as string | null, language: 'EN' as 'EN' | 'PT' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: f.language, t: (text: string, ...args: string[]) => translate(f.language, text, ...args) }) }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: [], revision: 0 } } }) }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: null, chainId: null }) }));
vi.mock('../state/supply-store', () => ({ useSupply: () => ({ record: null, retired: false, busy: false, error: f.error }) }));
vi.mock('../state/router-store', () => ({ useRouter: () => ({ record: null, retired: false, busy: false, error: f.error, notice: null, network: 'mainnet', available: true, runs: [], recovered: false,
  requoted: null, executionEnabled: true }) }));
vi.mock('./execution-concurrency-notes', () => ({ PendingExecutionNote: () => null, SolanaWalletGuardNote: () => null }));
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): a transfer FloFi Wallet refused read "declined in the wallet", and a Jupiter swap "did not return a signed transaction".
vi.mock('../state/robinhood-transfer-store', () => ({ useRobinhoodTransfer: () => ({ record: null, retired: false, busy: false, error: f.error, following: false }) }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => ({ record: null, retired: false, busy: false, error: f.error, network: 'Solana', owner: null, executionEnabled: true }) }));
const PANELS = { transfer: (await import('./robinhood-transfer-panel')).RobinhoodTransferPanel, jupiter: (await import('./jupiter-panel')).JupiterPanel, supply: (await import('./supply-panel')).SupplyPanel, borrow: (await import('./borrow-panel')).BorrowPanel, repay: (await import('./repay-panel')).RepayPanel,
  withdraw: (await import('./withdraw-panel')).WithdrawPanel, router: (await import('./router-panel')).RouterPanel };
const text = (Panel: (typeof PANELS)[keyof typeof PANELS]) => renderToStaticMarkup(<Panel view="execute"/>).replace(/&#x27;/g, '\'').replace(/&quot;/g, '"');

beforeEach(() => { f.error = null; f.language = 'EN'; });
describe('P05: FloFi Wallet\'s own refusal in the bridge and Aave panels', () => {
  it.each(Object.entries(PANELS))('%s: the exact reason, in English and Portuguese; any other unknown code keeps its general sentence', (_name, Panel) => {
    for (const code of ['FLOFI_WALLET_EXECUTION_NOT_ENABLED', 'FLOFI_WALLET_REVIEW_EXPIRING', 'FLOFI_WALLET_NO_MATCHING_REVIEW']) {
      const message = floFiWalletMessage(code)!;
      f.error = code; f.language = 'EN';
      expect(message).toBeTruthy();
      expect(text(Panel)).toContain(message);
      f.language = 'PT';
      expect(translate('PT', message)).not.toBe(message);
      expect(text(Panel)).toContain(translate('PT', message));
    }
    f.error = 'SOME_OTHER_CODE'; f.language = 'EN';
    expect(text(Panel)).not.toMatch(/FloFi Wallet/);
  });
});
