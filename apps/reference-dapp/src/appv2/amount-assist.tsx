// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * APPV2 — a Canvas card's source amount helpers (owner-requested 2026-12-05, after a common swap interface): the wallet's balance of the token
 * being spent (bottom right of the amount) and 25% · 50% · 75% · Max (top right, shown while the amount is hovered or focused).
 *
 * Nothing new is read, priced or decided here:
 * - The balance is the V2 page's one shared portfolio read (`portfolio-store.ts`, the sidebar card's request for the connected wallets): a card
 *   uses it only when its own signing wallet is that read's wallet; it never asks for another wallet.
 * - The asset is resolved, read and divided by the existing amount-shortcut rules (`domain/amount-shortcuts.ts`): one exact asset identity on a
 *   public mainnet the portfolio reads; unknown, partial or scaled balances are never a number; figures are rounded down; a Max of the network's
 *   native coin keeps that network's existing fee reserve (none offered where no reserve is defined).
 * - The same conservative rule as FloFi's amount question: when an earlier step funds this card, or another step spends or delivers the same
 *   asset on the same network, today's wallet balance says nothing about what this step can spend, so neither the balance nor a share of it is
 *   offered. A share of what an earlier step will deliver has no existing meaning and is not offered.
 * - A shortcut writes the amount through the card's own amount change (the same as typing it). It never simulates, signs or executes. A balance
 *   older than 30 s is read again first (the same shared request), and nothing is written if that figure changed.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { useLocale } from '../i18n/locale';
import type { CardAmountAssistProps } from '../components/composer-card';
import { amountBalance, amountShortcuts, amountSource, feeOnTopFor, shortcutFigure, workflowTouches, type AmountShortcutKey } from '../domain/amount-shortcuts';
import { networkCatalogsVersion, subscribeNetworkCatalogs } from '../domain/asset-catalogs';
import { networkIdentity } from '../domain/network-registry';
import { operationWalletAddress } from '../domain/wallet-inventory';
import { useWorkflow } from '../state/workflow-store';
import { useKeptPortfolio } from './portfolio-store';
import { Icon, paths } from './icons';
import styles from './amount-assist.module.css';

/** A balance older than this is read again before a shortcut writes its amount (the amount question's own rule). */
const FRESH_MS = 30_000;
const KEYS: readonly AmountShortcutKey[] = ['25', '50', '75', 'MAX'];
const LABEL: Readonly<Record<AmountShortcutKey, string>> = { '25': '25%', '50': '50%', '75': '75%', MAX: 'Max' };

/** The exact decimal text of `units` at `decimals` (what a person would type), or null for nothing. */
export function amountText(units: bigint, decimals: number): string | null {
  if (units <= 0n || !Number.isSafeInteger(decimals) || decimals < 0) return null;
  const digits = units.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals), fraction = decimals ? digits.slice(digits.length - decimals).replace(/0+$/, '') : '';
  return fraction ? `${whole}.${fraction}` : whole;
}
const sameAddress = (a: string | null | undefined, b: string | null | undefined, evm: boolean) => Boolean(a && b && (evm ? a.toLowerCase() === b.toLowerCase() : a === b));

/**
 * Final review (LENDING-2): the asset a card's helper reads. A Solana lending market of SOL names its asset by the wrapped-SOL mint, while the
 * step spends native SOL (the sequence runtime reads that mint so): the helper reads the native balance, whose Max keeps the fee reserve, never
 * a wrapped-SOL token account. Any other card is read as it names its asset (its exact reference, else its symbol).
 */
export const assistAsset = (token: string, tokenAddress: string | undefined): string =>
  tokenAddress === SOLANA_MAINNET_TOKENS.SOL.mint ? SOLANA_MAINNET_TOKENS.SOL.symbol : tokenAddress ?? token;

export function AmountAssist({ network, token, tokenAddress, action, owner, evmOwner, solanaOwner, nodeId, dependent, onPick }: CardAmountAssistProps) {
  const { t: tr, language } = useLocale();
  const lang = language === 'PT' ? 'PT' : 'EN';
  const { state } = useWorkflow();
  const kept = useKeptPortfolio();
  // The asset identity can only be resolved once the network's catalog is registered (re-resolved when one arrives).
  const catalogs = useSyncExternalStore(subscribeNetworkCatalogs, networkCatalogsVersion, networkCatalogsVersion);
  const identity = networkIdentity(network) ?? networkIdentity(network.replace(/ \(\d+\)$/, ''));
  const source = useMemo(() => { void catalogs; return identity?.copilot ? amountSource({ asset: assistAsset(token, tokenAddress), network: identity.copilot }) : null; },
    [catalogs, identity?.copilot, token, tokenAddress]);
  // The wallet that signs this step on its network, and the shared read's wallet of that ecosystem: the balance is shown only when they are the same.
  const evm = source?.ecosystem === 'evm';
  const signer = source ? operationWalletAddress(source.ecosystem, owner) ?? operationWalletAddress(source.ecosystem, evm ? evmOwner : solanaOwner) : null;
  const readWallet = source ? evm ? kept.evm : kept.solana : null;
  const ours = Boolean(signer && sameAddress(signer, readWallet, evm));
  // Funded by an earlier step, or the same asset is spent or delivered by another step: no balance and no share of it.
  const others = useMemo(() => ({ ...state.workflow, nodes: state.workflow.nodes.filter(node => node.nodeId !== nodeId) }), [state.workflow, nodeId]);
  const follows = !source || dependent || workflowTouches(others, source);
  const balance = source && ours && !follows && !kept.failed && kept.portfolio ? amountBalance(kept.portfolio, source) : null;
  const ready = balance?.kind === 'READY' ? balance : null;
  const feeOnTop = feeOnTopFor({ action }, source?.chain);
  const shortcuts = ready && source ? amountShortcuts(ready.units, source, { feeOnTop }) : [];
  // A pick waiting for a fresh read of the same wallets: written only if its figure is still the same.
  const scope = JSON.stringify([nodeId, signer, source?.chain, source?.address, source?.decimals]);
  const [pending, setPending] = useState<{ readonly scope: string; readonly key: AmountShortcutKey; readonly amount: string; readonly since: number } | null>(null);
  const pick = useRef(onPick); pick.current = onPick;
  useEffect(() => {
    if (!pending) return;
    if (pending.scope !== scope || !ours || follows) { setPending(null); return; }
    if (kept.loading) return;
    if (kept.at > pending.since && ready && source) {
      const now = amountShortcuts(ready.units, source, { feeOnTop }).find(item => item.key === pending.key);
      const again = now ? amountText(now.units, source.decimals) : null;
      if (again === pending.amount) pick.current(again);
    }
    if (kept.at > pending.since || kept.failed) setPending(null);
  }, [pending, scope, ours, follows, kept.loading, kept.at, kept.failed, ready, source, feeOnTop]);
  if (!source || !ready) return null;
  const figure = (units: bigint, short = true) => shortcutFigure(units, source.decimals, source.symbol, lang, short);
  const networkName = identity?.name ?? network;
  function choose(key: AmountShortcutKey) {
    const shortcut = shortcuts.find(item => item.key === key), amount = shortcut && source ? amountText(shortcut.units, source.decimals) : null;
    if (!amount || !ready || pending) return;
    const observed = ready.observedAt ? Date.parse(ready.observedAt) : NaN;
    const age = Date.now() - (Number.isFinite(observed) ? Math.min(observed, kept.at) : kept.at);
    if (!kept.loading && age <= FRESH_MS) { onPick(amount); return; }
    setPending({ scope, key, amount, since: kept.at });
    kept.refresh();
  }
  const offered = ready.units > 0n && shortcuts.some(item => item.amount !== null);
  return <span className={styles.assist} data-amount-assist="">
    {offered && <span className={styles.shortcuts} data-amount-shortcuts="" role="group" aria-label={tr('Amount shortcuts')} aria-busy={pending ? true : undefined}>
      {KEYS.map(key => {
        const shortcut = shortcuts.find(item => item.key === key), usable = Boolean(shortcut?.amount);
        const exact = shortcut && usable ? figure(shortcut.units, false) : null;
        const name = key === 'MAX' ? tr('Max') : LABEL[key];
        return <button key={key} type="button" className={styles.shortcut} data-shortcut={key} disabled={!usable || Boolean(pending)} title={exact ?? undefined}
          aria-label={exact ? key === 'MAX' ? tr('Use your maximum: {0}', exact) : tr('Use {0} of your balance: {1}', LABEL[key], exact) : name}
          onClick={event => { event.stopPropagation(); choose(key); }}>{name}</button>;
      })}
    </span>}
    <span className={styles.balance} data-amount-balance="" title={tr('Balance on {0}: {1}', networkName, figure(ready.units, false))}>
      <Icon size={12}>{paths.wallet}</Icon>
      <span aria-hidden="true">{figure(ready.units)}</span>
      <span className={styles.srOnly}>{tr('Balance on {0}: {1}', networkName, figure(ready.units, false))}</span>
    </span>
  </span>;
}
