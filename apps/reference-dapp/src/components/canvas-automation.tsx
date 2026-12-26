// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-AUTOMATION-002: "Automate this workflow" — the exact workflow already in the Canvas, never rebuilt or reinterpreted. The server
 * derives its steps by exact node reproduction (`automations/automation-steps.ts`) and names the precise reason for anything it cannot run.
 *
 *   Ask every time          AUTOMATION-001 unchanged: its own create form, prefilled with the Canvas's one step (one-step workflows only,
 *                           as AUTOMATION-001's owner execution is one step).
 *   Automatic within limits what this panel reads are swaps, which cannot be automatic yet (ADR-0012): the choice says so. A transfer or an Aave deposit is made automatic on the Automations page.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { canvasAutomationSteps } from '../app/automation-action';
import { EXECUTION_ROUTES, quoteOfNetwork, type RouteAction } from '../automations/assets';
import { tokenLabel } from '../automations/explain';
import type { AutomationStep, AutomationSteps } from '../automations/automation-steps';
import { useLocale } from '../i18n/locale';
import { automaticText } from '../domain/automatic-mode';
import { DELEGATION_ERROR_TEXT } from './delegated-automations';

export type CanvasAutomationDraft = { readonly workflow: unknown; readonly name: string; readonly dismiss: () => void };
const NETWORK_LABEL: Readonly<Record<string, string>> = { 'base-sepolia': 'Base Sepolia', 'ethereum-sepolia': 'Ethereum Sepolia', 'solana-devnet': 'Solana Devnet', base: 'Base', solana: 'Solana', ethereum: 'Ethereum',
  'arbitrum-one': 'Arbitrum One', robinhood: 'Robinhood Chain' };
const MAINNET_CHAINS = new Set(['eip155:1', 'eip155:8453', 'eip155:42161', 'eip155:10', 'eip155:4663', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d']);
const REFUSAL_TEXT: Readonly<Record<string, string>> = {
  AUTOMATION_WORKFLOW_NOT_REPRESENTABLE: 'Some steps cannot run as an automation yet.', AUTOMATION_WORKFLOW_EMPTY: 'Add an action to the Canvas first.',
  AUTOMATION_WORKFLOW_TOO_LONG: 'An automation can have at most four steps.', AUTOMATION_WORKFLOW_ORDER_UNSUPPORTED: 'A step depends on a later step; reorder the Canvas first.',
  AUTOMATION_WORKFLOW_INVALID: 'The Canvas workflow could not be read.', WALLET_SESSION_REQUIRED: 'Verify wallet ownership to automate this workflow.',
  ASSET_CATALOG_UNAVAILABLE: 'FloFi could not read this network\'s swap catalog. Try again.',
  TEST_NETWORK_NOT_AVAILABLE: 'This workflow uses a test network. FloFi runs on mainnets only: rebuild it on its mainnet in the Canvas first.',
};
const labelOf = (r: RouteAction) => {
  if (r.asset === 'TOKEN') {
    const token = tokenLabel({ mint: r.token.mint, symbol: r.token.symbol }), quote = quoteOfNetwork(r.network) ?? '';
    return `${r.amount} ${r.side === 'BUY' ? `${quote} → ${token}` : `${token} → ${quote}`} · ${NETWORK_LABEL[r.network] ?? r.network}`;
  }
  const route = EXECUTION_ROUTES[r.asset].find(x => x.network === r.network && (r.asset !== 'BTC' || x.quote === r.quote));
  if (!route) return `${r.amount} · ${NETWORK_LABEL[r.network] ?? r.network}${r.recipient ? ' · ' + r.recipient : ''}`;
  const [from, to] = r.side === 'BUY' ? [route.quote, route.base] : [route.base, route.quote];
  return `${r.amount} ${from} → ${to} · ${NETWORK_LABEL[r.network] ?? r.network}${r.recipient ? ' · ' + r.recipient : ''}`;
};
/** Why a Canvas step cannot run as an automation: precise, before anything is created. */
const reasonOf = (s: AutomationStep) => MAINNET_CHAINS.has(s.chainId) ? 'real-funds networks are disabled for automatic execution'
  : s.actionType !== 'asset.swap.exact-input' ? 'this action cannot run automatically yet' : 'FloFi cannot reproduce this step exactly';
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

export function CanvasAutomation({ canvas, confirm }: { canvas: CanvasAutomationDraft; confirm: (route: RouteAction) => ReactNode }) {
  const { t, language } = useLocale();
  const [steps, setSteps] = useState<AutomationSteps | null>(null), [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSteps(null); setCode(null);
    void canvasAutomationSteps(canvas.workflow).then(r => { if (!live) return; if (r.ok) setSteps(r.value); else setCode(r.code); }).catch(() => { if (live) setCode('AUTOMATIONS_UNAVAILABLE'); });
    return () => { live = false; };
  }, [canvas.workflow]);
  const refusal = code ?? (steps && !steps.ok ? steps.code : null);
  return <section className="automation-card canvas-automation" aria-label={t('Automate this workflow')}>
    <header className="automation-card-head"><div><h3>{t('Automate this workflow')}</h3><p>{t('From your Canvas: {0}', canvas.name)}</p></div></header>
    {steps ? <ul className="delegation-steps">{steps.steps.map(s => <li key={s.nodeId} data-ok={s.route ? 'true' : 'false'}>
      {t('Step {0}', String(s.index + 1))} · {s.route ? labelOf(s.route) : t('not covered: {0}', t(reasonOf(s)))}</li>)}</ul>
      : !refusal && <p className="muted">{t('Reading your Canvas workflow…')}</p>}
    {refusal && <p className="error-banner" role="alert">{t(REFUSAL_TEXT[refusal] ?? DELEGATION_ERROR_TEXT[refusal] ?? 'FloFi could not complete this ({0}).', refusal)} {t('Nothing was created.')}</p>}
    {steps?.ok && <>
      <div className="delegation-mode" role="radiogroup" aria-label={t('Execution')}>
        <label><input type="radio" name="canvas-automation-mode" checked readOnly/> {t('Ask every time')}</label>
        <label><input type="radio" name="canvas-automation-mode" checked={false} disabled readOnly/> {t('Automatic within limits')}</label>
        <p className="muted">{t('Your wallet confirms and pays network fees.')} {automaticText(steps.steps.length > 1 ? 'AUTOMATION_WALLET_ONE_STEP_ONLY' : 'AUTOMATION_WALLET_SWAP_UNSUPPORTED', language === 'PT' ? 'PT' : 'EN')}</p>
      </div>
      {steps.steps.length === 1 ? confirm(steps.steps[0]!.route)
        : <p className="muted">{t('Ask every time runs one-step workflows. This workflow has {0} steps: run it from the Canvas, where your own wallet confirms and pays for each step.', String(steps.steps.length))}</p>}
    </>}
    <div className="automation-row-actions"><button type="button" className="workspace-action" onClick={canvas.dismiss}>{t('Use a new workflow instead')}</button></div>
  </section>;
}
