// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001 (UX-02): 25% · 50% · 75% · Max under FloFi's own question for an amount.
 *
 * A shortcut writes only the amount, as the person's answer (the same path as typing it), after reading the balance again. It never signs,
 * approves, submits, executes or skips Simulate and Review. Without an authoritative balance of the exact asset in the wallet that would sign,
 * the buttons stay visible but disabled, with the reason; nothing is estimated.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { samePortfolioWallet, shortcutPortfolio, useKeptPortfolio } from '../appv2/portfolio-store';
import { amountBalance, amountShortcuts, amountSource, feeOnTopFor, NATIVE_FEE_RESERVE, relativeShortcut, shortcutFigure, workflowTouches, type AmountShortcut, type AmountShortcutKey,
  type AwaitingAmount } from '../domain/amount-shortcuts';
import { networkCatalogsVersion, subscribeNetworkCatalogs } from '../domain/asset-catalogs';
import type { WalletPortfolio } from '../domain/wallet-portfolio';
import type { Workflow } from '../domain/initial-workflow';
import { networkOfCopilot } from '../domain/network-registry';
import { ensureNetworkCatalog } from '../state/asset-catalog-store';
import { useLocale } from '../i18n/locale';

type Read = { readonly status: 'loading' } | { readonly status: 'ready'; readonly units: bigint; readonly observedAt: string | null }
  | { readonly status: 'unavailable'; readonly reason: 'wallet' | 'balance' };
const LABEL: Readonly<Record<AmountShortcutKey, string>> = { '25': '25%', '50': '50%', '75': '75%', MAX: 'Max' };
/** A balance older than this is read again before a shortcut writes its amount. */
const FRESH_MS = 30_000;

export function AmountShortcuts({ request, evm, solana, workflow, disabled, stillOpen, onPick }: { request: AwaitingAmount; evm: string | null; solana: string | null;
  workflow: Workflow; disabled: boolean;
  /** Whether FloFi still waits for this same amount (read again after the balance read: the conversation may have moved on meanwhile). */
  stillOpen(): boolean; onPick(amount: string): void }) {
  const { t: tr, language } = useLocale();
  const lang = language === 'PT' ? 'PT' : 'EN';
  // Keyed on the asset and network written (the request object is rebuilt on every render of the panel).
  const { asset, network } = request;
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-01): the question can render before the network's catalog is registered; the asset identity is
  // re-resolved when a catalog arrives (and the missing catalog is loaded below), so the shortcuts appear instead of silently never rendering.
  const catalogVersion = useSyncExternalStore(subscribeNetworkCatalogs, networkCatalogsVersion, networkCatalogsVersion);
  const source = useMemo(() => { void catalogVersion; return amountSource({ asset, network }); }, [asset, network, catalogVersion]);
  const identity = networkOfCopilot(network);
  useEffect(() => { if (!source && identity.catalog) void ensureNetworkCatalog(false, identity.chain); }, [source, identity.catalog, identity.chain]);
  const owner = source ? source.ecosystem === 'evm' ? evm : solana : null;
  // A step already in the workflow spends or delivers this asset here: today's balance says nothing about this step (no shortcut at all).
  const follows = useMemo(() => source ? workflowTouches(workflow, source) : true, [source, workflow]);
  // Follow the same wallet snapshot as an open Canvas card. A change of snapshot
  // reuses the already completed read, never a request per question.
  const kept = useKeptPortfolio();
  const snapshot = source && owner && kept.portfolio && samePortfolioWallet(kept.portfolio, source.ecosystem, owner)
    ? kept.portfolio : null;
  const scope = JSON.stringify([owner, asset, network]);
  const currentScope = useRef(scope); currentScope.current = scope;
  const [answer, setAnswer] = useState<{ scope: string; value: Read } | null>(null);
  const [changed, setChanged] = useState(false), [working, setWorking] = useState(false);
  const readAt = useRef(0), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const interpret = useCallback((portfolio: WalletPortfolio | null): Read => {
    if (!source || !owner) return { status: 'unavailable', reason: 'wallet' };
    if (!portfolio || !samePortfolioWallet(portfolio, source.ecosystem, owner)) return { status: 'unavailable', reason: 'balance' };
    const balance = amountBalance(portfolio, source);
    return balance.kind === 'READY' ? { status: 'ready', units: balance.units, observedAt: balance.observedAt }
      : { status: 'unavailable', reason: 'balance' };
  }, [source, owner]);
  const read: Read = snapshot ? interpret(kept.failed ? null : snapshot) : answer?.scope === scope ? answer.value : { status: 'loading' };
  const load = useCallback(async (fresh: number): Promise<Read> => {
    if (!source || !owner) return { status: 'unavailable', reason: 'wallet' };
    const portfolio = await shortcutPortfolio(evm, solana, source.ecosystem, fresh).catch(() => null);
    readAt.current = Date.now();
    return interpret(portfolio);
  }, [source, owner, evm, solana, interpret]);
  useEffect(() => {
    if (follows) return;
    let live = true;
    setAnswer(null); setChanged(false);
    void load(FRESH_MS).then(next => { if (live) setAnswer({ scope, value: next }); });
    return () => { live = false; };
  }, [load, follows, scope]);
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: "todo o USDC que tenho", "half my ETH": the share the person already named is offered first, with the exact
  // figure this read gives; one click sends it through the same fresh-read checks as any shortcut (specialist review: never sent by itself, so the
  // answer is always the person's own action and can never be sent twice).
  const relative = request.relative ?? null;
  const relativeAnswer = source && relative && read.status === 'ready' ? relativeShortcut(read.units, source, relative, { feeOnTop: feeOnTopFor(request, source.chain) }) : null;
  if (!source || follows) return null;
  const feeOnTop = feeOnTopFor(request, source?.chain);
  const shortcuts: readonly AmountShortcut[] = read.status === 'ready' ? amountShortcuts(read.units, source, { feeOnTop }) : [];
  /** The amount one choice writes from a read (a shortcut key, or the share the person named). */
  const amountOf = (key: AmountShortcutKey | 'RELATIVE', units: bigint): string | null => !source ? null : key === 'RELATIVE'
    ? relative ? relativeShortcut(units, source, relative, { feeOnTop }).amount : null : amountShortcuts(units, source, { feeOnTop }).find(item => item.key === key)?.amount ?? null;
  async function pick(key: AmountShortcutKey | 'RELATIVE') {
    if (!source || read.status !== 'ready' || working) return;
    const shown = amountOf(key, read.units);
    if (!shown) return;
    setWorking(true);
    try {
      // Stale protection: an older read is read again; if the amount this button showed is no longer right, nothing is sent.
      // Age from when the balance was observed (the server may answer from a recent snapshot), else from when this browser received it.
      let current: Read = read;
      const observed = read.observedAt ? Date.parse(read.observedAt) : NaN;
      const at = snapshot ? kept.at : readAt.current;
      if ((snapshot && kept.loading) || Date.now() - (Number.isFinite(observed) ? Math.min(observed, at) : at) > FRESH_MS) {
        current = await load(0);
        if (!alive.current || currentScope.current !== scope) return;
        setAnswer({ scope, value: current });
      }
      const now = current.status === 'ready' ? amountOf(key, current.units) : null;
      if (now !== shown) { if (alive.current) setChanged(true); return; }
      // The question may have closed or changed while the balance was read again: never answer a different one.
      if (!alive.current || !stillOpen()) return;
      onPick(shown);
    } finally { if (alive.current) setWorking(false); }
  }
  const symbol = source.symbol, networkName = networkOfCopilot(request.network).name;
  const time = read.status === 'ready' && read.observedAt ? new Date(read.observedAt).toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : null;
  const reserve = source.native ? NATIVE_FEE_RESERVE[source.chain] ?? null : null;
  const busy = disabled || working || read.status === 'loading';
  const relativeFigure = relativeAnswer?.amount ? shortcutFigure(relativeAnswer.units, source.decimals, symbol, lang, false) : null;
  const relativeLabel = relative && relativeFigure ? relative.kind === 'ALL' ? tr('Use all your {0} on {1}: {2}', symbol, networkName, relativeFigure)
    : relative.kind === 'FRACTION' ? tr('Use {0}/{1} of your {2} on {3}: {4}', relative.numerator, relative.denominator, symbol, networkName, relativeFigure)
    : relative.keep !== undefined ? tr('Use all your {0} on {1} except {2}: {3}', symbol, networkName, shortcutFigure(BigInt(relative.keep), source.decimals, symbol, lang, false), relativeFigure)
    : tr('Use {0}% of your {1} on {2}: {3}', lang === 'PT' ? relative.percent.replace('.', ',') : relative.percent, symbol, networkName, relativeFigure) : null;
  const balanceFigure = read.status === 'ready' ? shortcutFigure(read.units, source.decimals, symbol, lang) : '';
  const shortfall = relativeAnswer?.shortfall === 'ZERO' ? tr('Your {0} balance on {1} is {2}, so there is nothing to use for this request. Add funds or type an amount.', symbol, networkName, balanceFigure)
    : relativeAnswer?.shortfall === 'RESERVE' ? tr('FloFi keeps {0} for network fees, so that share of your {1} cannot be used. Type a smaller amount.',
      shortcutFigure(reserve ?? 0n, source.decimals, symbol, lang), balanceFigure)
    : relativeAnswer?.shortfall === 'FEE' ? tr('The FloFi fee is added on top of a transfer, so that share of your {0} cannot be sent. Type a smaller amount.', balanceFigure)
    : relativeAnswer?.shortfall ? tr('FloFi cannot write that share of your balance as an amount here. Type an amount.') : null;
  // BUILD-FLOFI-PRODUCT-FIX-003 (P04): a verified zero (every listed token of this network was read for this wallet) disabled all four buttons with no
  // reason. It now says so, naming the wallet that was read, so a balance held in another wallet or on another network is recognisable. A read that
  // failed is never this case (it is 'unavailable' above), and typing an amount stays possible.
  const wallet = owner ? `${owner.slice(0, 6)}…${owner.slice(-4)}` : '';
  const zero = read.status === 'ready' && read.units === 0n && !relativeAnswer
    ? tr('Wallet {0} has no {1} on {2}, so the shortcuts cannot be used. You can still type an amount.', wallet, symbol, networkName) : null;
  return <div className="amount-shortcuts">
    {relativeLabel && <div className="copilot-options" role="group" aria-label={tr('The amount you asked for')}>
      <button type="button" className="chat-action amount-shortcut" data-variant="primary" data-shortcut="relative" disabled={busy}
        onClick={() => void pick('RELATIVE')}>{relativeLabel}</button></div>}
    <div className="copilot-options" role="group" aria-label={tr('Amount shortcuts')} aria-busy={read.status === 'loading' || working || undefined}>
      {(['25', '50', '75', 'MAX'] as const).map(key => {
        const shortcut = shortcuts.find(item => item.key === key), amount = shortcut?.amount ?? null;
        const name = key === 'MAX' ? tr('Max') : LABEL[key];
        // People read the exact amount in their language's separators; the answer sent stays the canonical decimal text.
        const exact = shortcut && amount ? shortcutFigure(shortcut.units, source.decimals, symbol, lang, false) : null;
        const accessible = exact ? key === 'MAX' ? tr('Use your maximum: {0}', exact) : tr('Use {0} of your balance: {1}', LABEL[key], exact) : name;
        return <button key={key} type="button" className="chat-action amount-shortcut" data-variant="secondary" data-shortcut={key} disabled={busy || !amount}
          aria-label={accessible} title={exact ?? undefined} onClick={() => void pick(key)}>
          <span>{name}</span>{shortcut && amount && <small className="amount-shortcut-figure" aria-hidden="true">{shortcutFigure(shortcut.units, source.decimals, symbol, lang)}</small>}
        </button>;
      })}
    </div>
    <p className="amount-shortcuts-note" role="status">
      {read.status === 'loading' ? tr('Reading your balance…')
        : read.status === 'unavailable' ? tr(read.reason === 'wallet' ? 'Connect the wallet that will sign to use your balance. You can still type an amount.'
          : 'Your balance could not be read. Type an amount instead.')
          : changed ? tr('Your balance changed. Check the amounts and choose again.')
          : shortfall ? shortfall
            : <>{time ? tr('Balance on {0} at {1}: {2}', networkName, time, shortcutFigure(read.units, source.decimals, symbol, lang))
              : tr('Balance on {0}: {1}', networkName, shortcutFigure(read.units, source.decimals, symbol, lang))}
            {zero ? <> {zero}</> : <>
              {reserve !== null && <> {tr('Max keeps {0} for network fees.', shortcutFigure(reserve, source.decimals, symbol, lang))}</>}
              {' '}{tr('Nothing is signed: you still simulate and review.')}</>}</>}
    </p>
  </div>;
}
