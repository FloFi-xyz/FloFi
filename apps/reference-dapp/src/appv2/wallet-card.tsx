// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import type { TopBarWalletView } from '../components/top-bar';
import { HeaderSettings, type HeaderSettingsView } from '../components/header-settings';
import { Icon, paths } from './icons';
import { ecosystemValue, formatUsd, samePortfolioWallet, useDisplayedPortfolio } from './portfolio-store';
import { partialValuation, type WalletPortfolio } from '../domain/wallet-portfolio';
import { moneyText } from '../domain/portfolio-snapshot-text';
import { SettingsDialog } from './settings';
import { closeAccount, openAccount, returnFromAccount, useAccountSection } from './account-dialog';
import type { ShellView } from '../components/app-shell';
import { floFiWalletProviderKey } from '../wallet/flofi-wallet-sync';
import { useFundsOffered } from './add-funds';
import { openAddFunds } from '../state/add-funds';
import styles from './wallet.module.css';

/**
 * APPV2 — the wallet card at the foot of the sidebar and its menu (Sidebar board).
 *
 * Presentation only. The wallet shown, its restoration, Connect and the session action come from the existing header (`TopBarWalletView`); the
 * language, theme, account presence and the one Disconnect / Log out come from the existing Settings menu (`HeaderSettingsView`). This file
 * decides nothing about a wallet or a session: it draws those values and calls those actions.
 */
/** BUILD-FLOFI-PRODUCT-FIX-005 (P03): a pair is one toggle; clicking its checked side checks the other, so focus follows the checked side. */
const focusOther = (button: HTMLButtonElement) => {
  if (button.getAttribute('aria-checked') !== 'true') return;
  [...button.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []].find(other => other !== button)?.focus();
};
const shortAddress = (address: string) => address.length > 13 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;

/**
 * What the card says the wallet is worth: the verified value, "Partial" beside or instead of it while a network was not read, and zero only for a wallet read whole that holds nothing
 * (BUILD-FLOFI-PRODUCT-FIX-010, P05). The dash is left for balances nobody prices, and for a read that did not come.
 */
export function walletWorth(portfolio: WalletPortfolio | null, ecosystem: 'evm' | 'solana', language: 'EN' | 'PT', tr: (text: string, ...values: string[]) => string): string {
  const value = portfolio && ecosystemValue(portfolio, ecosystem), partial = portfolio !== null && partialValuation(portfolio, ecosystem);
  if (value) return partial ? tr('Partial {0}', formatUsd(value, language)) : formatUsd(value, language);
  const networks = portfolio?.networks.filter(network => network.ecosystem === ecosystem) ?? [];
  if (networks.some(network => network.status === 'UNAVAILABLE')) return tr('Partial');
  return networks.length && !partial && networks.every(network => network.status === 'READ') && !portfolio!.holdings.some(holding => networks.some(network => network.id === holding.networkId)) ? moneyText('0.00', language).replace('US$ ', '$') : '—';
}

export function WalletCard({ wallet, wallets, rail, attention, page, closeDrawer }: {
  wallet: TopBarWalletView;
  /** The addresses connected in this page: the wallets whose balances the card's value is read for (the Portfolio page's own read). */
  wallets: ShellView['wallets'];
  /** The sidebar is collapsed to its rail: the card is its avatar, and the menu carries what the card cannot show. */
  rail: boolean;
  /** Where wallet attention is shown (above the page, on every width); null until that element exists. */
  attention: HTMLElement | null;
  /** The existing secondary pages, for the sections of Settings that are those pages (Passkeys, Privacy and memory). */
  page: ShellView['page'];
  closeDrawer(): void;
}) {
  // The existing Settings menu resolves the preferences and the session action; this card is its presentation.
  return <HeaderSettings onDisconnect={wallet.disconnect} disconnectDisabled={wallet.disconnectDisabled}
    render={settings => <Card wallet={wallet} wallets={wallets} settings={settings} rail={rail} attention={attention} page={page} closeDrawer={closeDrawer}/>}/>;
}

function Card({ wallet, wallets, settings, rail, attention, page, closeDrawer }: Parameters<typeof WalletCard>[0] & { settings: HeaderSettingsView }) {
  const { t: tr, language } = useLocale();
  const [open, setOpen] = useState(false);
  // Minha conta is opened from this menu (and from anything in V2 that leads to one of its sections) and reads the same live values as it.
  const settingsTab = useAccountSection(), setSettingsTab = openAccount;
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const card = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuId = useId();
  const active = wallet.active, funds = useFundsOffered();
  // The wallet's verified value: the Portfolio page's own read, shared (one request for both; see portfolio-store.ts). Shown only for the
  // wallet that read is about; while it is being read there is no figure, and when it has none the card says so. Never a zero by default (`walletWorth`).
  const balances = useDisplayedPortfolio(wallets.evm, wallets.solana, active);
  const own = active && balances.portfolio && samePortfolioWallet(balances.portfolio, active.ecosystem, active.address) ? balances.portfolio : null, value = active && own ? ecosystemValue(own, active.ecosystem) : null;
  const worth = !active ? null : balances.loading && !value ? null : walletWorth(own, active.ecosystem, language === 'PT' ? 'PT' : 'EN', tr);
  const worthHint = value ? tr('Verified prices only') : worth === '—' || worth === tr('Partial') ? tr('Valuation unavailable') : undefined;
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  useEffect(() => { setCopy('idle'); }, [active?.address]);

  async function copyAddress() {
    if (!active) return;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    try { await navigator.clipboard.writeText(active.address); setCopy('copied'); copyTimer.current = setTimeout(() => setCopy('idle'), 2000); }
    // The full address stays selectable under the card until the next attempt (the existing fallback of the address control).
    catch { setCopy('failed'); }
  }
  // The menu opens above the card, as wide as the card; from the rail it opens beside it. Placed against the viewport, so the sidebar's own
  // clipping (it scrolls and animates its width) never cuts it.
  useLayoutEffect(() => {
    if (!open || !card.current) return;
    const box = card.current.getBoundingClientRect();
    // Review (frontend-ux): the menu grows upward from its bottom edge, so its height is bounded by the room above that edge (it scrolls there),
    // never by the window alone: its first items (the wallet choices) always stay on screen.
    const bottom = rail ? Math.max(12, window.innerHeight - box.bottom) : window.innerHeight - box.top + 8;
    setPlace({ left: rail ? box.right + 12 : box.left, bottom, width: rail ? 248 : Math.max(box.width, 232), maxHeight: Math.max(160, window.innerHeight - bottom - 12) });
  }, [open, rail]);
  useEffect(() => {
    if (!open) return;
    const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) trigger.current?.focus({ preventScroll: true }); };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target) && !card.current?.contains(event.target)) close(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } };
    const away = () => close(false);
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key); window.addEventListener('resize', away);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); window.removeEventListener('resize', away); };
  }, [open]);
  // Opened from the keyboard or the pointer alike: focus enters the menu, and the arrow keys move through its items.
  // Review (frontend-ux): the first item that can take focus.
  useEffect(() => { if (open && place) menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true }); }, [open, place]);
  function onMenuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    // APPV2 (FRONTEND-UX-13): the menu is drawn at the end of the V2 root, so Tab past its last item (or back past its first) would leave the
    // page: the menu closes and Tab goes on from the button that opened it (the browser moves focus on from there; nothing is prevented).
    if (event.key === 'Tab') {
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')], at = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey ? at <= 0 : at === items.length - 1) { setOpen(false); trigger.current?.focus({ preventScroll: true }); }
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
  // APPV2 (FRONTEND-UX-6f): an item after which the person stays here (Try again) returns focus to the menu's button as the menu closes.
  const choose = (run: () => void, returnFocus = false) => () => { setOpen(false); if (returnFocus) trigger.current?.focus({ preventScroll: true }); run(); };
  const sessionLabel = settings.signedIn ? 'Log out' : 'Disconnect';
  const toggle = () => { settings.prefetch(); setOpen(value => !value); };
  const statusText = wallet.state === 'restoring' ? 'Restoring wallet…' : wallet.state === 'initializing' ? 'Setting up your wallet…'
    : wallet.state === 'failed' ? wallet.failureCode === 'ACCOUNT_WALLET_LINKED_ELSEWHERE' ? 'That wallet already belongs to another FloFi account. Nothing was merged or moved.'
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): Privy's session ended before FloFi's (top-bar.tsx); connecting the wallet again would change nothing.
      : wallet.failureCode === 'FLOFI_WALLET_SIGN_IN_REQUIRED' ? 'Sign in again to use your FloFi wallet.' : "Your wallet couldn't be set up."
      : wallet.displayedKind === 'solana' ? 'Solana wallet not connected' : 'Wallet not connected';
  const canConnect = wallet.state === 'disconnected' || wallet.state === 'failed';
  const canRetry = wallet.state === 'failed' && wallet.failureCode !== 'ACCOUNT_WALLET_LINKED_ELSEWHERE';

  return <>
    {/* KAN-40: the whole wallet block opens its menu with the pointer (its own buttons keep their action); the ⌃⌄ button stays the keyboard control. */}
    <div ref={card} className={styles.card} data-rail={rail || undefined} data-state={wallet.state} data-menu-trigger={!rail && active ? '' : undefined}
      onClick={!rail && active ? event => { if (!(event.target instanceof Element && event.target.closest('button, a'))) toggle(); } : undefined}>
      {rail
        /* The rail: the avatar alone opens the menu, which then also names the wallet and offers Connect. */
        ? <button ref={trigger} type="button" className={styles.avatarButton} aria-label={tr('Open wallet menu')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
          title={active ? `${shortAddress(active.address)}${active.network ? ` · ${tr(active.network)}` : ''}` : tr(statusText)} onClick={toggle} onPointerEnter={settings.prefetch} onFocus={settings.prefetch}>
          <Avatar wallet={active}/></button>
        : <>
          <Avatar wallet={active}/>
          {active
            ? <span className={styles.identity} title={`${active.providerName ? `${active.providerName} · ` : ''}${active.address}${active.network ? ` · ${tr(active.network)}` : ''}`}>
              <span className={styles.address}><span aria-hidden="true">{shortAddress(active.address)}</span><span className={styles.srOnly}>{active.address}</span></span>
              {(active.network || worth) && <span className={styles.facts}>{active.network && <span>{tr(active.network)}</span>}
                {worth && <span title={worthHint}>{worth}</span>}</span>}
            </span>
            /* No wallet: the card itself is the way to connect one (the existing Connect); while one is restored or set up, it says so. */
            : wallet.state === 'disconnected'
              ? <button type="button" className={styles.connect} data-wallet-lifecycle={wallet.state} onClick={wallet.connect} disabled={wallet.connectBusy}>{tr('Connect Wallet')}</button>
              : <span className={styles.identity}><span className={styles.status} role="status" data-wallet-lifecycle={wallet.state}>{tr(statusText)}</span></span>}
          {active && <button type="button" className={styles.iconButton} aria-label={tr('Copy full address')} title={tr(copy === 'copied' ? 'Copied' : 'Copy address')} data-copy-state={copy}
            onClick={() => void copyAddress()}><Icon size={16}>{copy === 'copied' ? paths.check : paths.copy}</Icon></button>}
          <button ref={trigger} type="button" className={styles.iconButton} aria-label={tr('Open wallet menu')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
            onClick={toggle} onPointerEnter={settings.prefetch} onFocus={settings.prefetch}><Icon size={16}>{paths.updown}</Icon></button>
        </>}
    </div>
    {/* Review (frontend-ux): the wallet and network shown, announced when they change (a switch or a choice from the menu). */}
    {active && <span className={styles.srOnly} role="status" aria-live="polite">{`${tr(active.ecosystem === 'solana' ? 'Solana wallet' : 'EVM wallet')}${active.network ? ` · ${tr(active.network)}` : ''}`}</span>}
    {!rail && active && <span className={styles.srOnly} role="status" aria-live="polite">{copy === 'copied' ? tr(active.ecosystem === 'solana' ? 'Solana address copied.' : 'EVM address copied.') : copy === 'failed' ? `${tr('Copy unavailable.')} ${active.address}` : ''}</span>}
    {!rail && active && copy === 'failed' && <p className={styles.copyFallback} aria-hidden="true">{tr('Copy unavailable.')} <span>{active.address}</span></p>}

    {open && place && createPortal(<div ref={menu} id={menuId} className={styles.menu} role="menu" aria-label={tr('Wallet menu')} style={place} data-appv2-layer="" onKeyDown={onMenuKey}>
      {rail && <div className={styles.menuWallet}>
        {active ? <><span className={styles.address}>{shortAddress(active.address)}</span>{active.network && <span className={styles.network}>{tr(active.network)}</span>}</>
          : <span className={styles.status}>{tr(statusText)}</span>}
      </div>}
      {rail && active && worth && <div className={styles.menuWallet}><span className={styles.network} title={worthHint}>{worth}</span></div>}
      {/* Without a wallet the way to connect one is here too (and the way to try again when its setup failed); never a separate button under the card. */}
      {!active && canRetry && <button type="button" role="menuitem" className={styles.item} onClick={choose(wallet.retry, true)}>{tr(wallet.failureCode === 'PRIVY_ACCOUNT_MISMATCH' || wallet.failureCode === 'FLOFI_WALLET_SIGN_IN_REQUIRED' ? 'Sign in again' : 'Try again')}</button>}
      {!active && canConnect && (rail || wallet.state === 'failed') && <button type="button" role="menuitem" className={styles.item} disabled={wallet.connectBusy} onClick={choose(wallet.connect)}>{tr('Connect Wallet')}</button>}
      {rail && active && <button type="button" role="menuitem" className={styles.item} onClick={() => void copyAddress()}>{tr(copy === 'copied' ? 'Copied' : 'Copy full address')}</button>}
      {(rail || (!active && wallet.state === 'failed')) && <div className={styles.divider} role="separator"/>}
      {/* KAN-40: the connected wallets to choose between (an explicit choice; it connects and signs nothing). V2 UX cleanup 001: the menu lists
          no networks; the wallet's network follows the workflow through the existing switch (the attention line below). */}
      {active && wallet.wallets && wallet.wallets.length > 1 && <div role="group" aria-label={tr('Wallet')} className={styles.group}>
        <p className={styles.groupTitle} aria-hidden="true">{tr('Wallet')}</p>
        {wallet.wallets.map(item => <button key={item.ecosystem} type="button" role="menuitemradio" aria-checked={item.selected} className={styles.item}
          onClick={choose(() => wallet.selectWallet?.(item.ecosystem), true)}>
          <span className={styles.itemText}>{tr(item.ecosystem === 'solana' ? 'Solana wallet' : 'EVM wallet')} <span className={styles.network}>{shortAddress(item.address)}</span></span>
          {item.selected && <Icon size={16} stroke={2}>{paths.check}</Icon>}</button>)}
      </div>}
      {active && (wallet.wallets?.length ?? 0) > 1 && <div className={styles.divider} role="separator"/>}
      {/* BUILD-FLOFI-PRODUCT-FIX-005 (P03): each pair is one toggle — either side, the selected one included, switches to the other value (the same
          preferences as My account → General). */}
      <div className={styles.row}><span id={`${menuId}-language`}>{tr('Language')}</span>
        <span className={styles.segmented} role="group" aria-labelledby={`${menuId}-language`}>
          {(['PT', 'EN'] as const).map(value => <button key={value} type="button" role="menuitemradio" aria-checked={settings.language === value} lang={value === 'PT' ? 'pt-BR' : 'en'}
            onClick={event => { settings.setLanguage(settings.language === 'PT' ? 'EN' : 'PT'); focusOther(event.currentTarget); }}>{value}</button>)}</span></div>
      <div className={styles.row}><span id={`${menuId}-theme`}>{tr('Theme')}</span>
        <span className={styles.segmented} role="group" aria-labelledby={`${menuId}-theme`}>
          {(['light', 'dark'] as const).map(value => <button key={value} type="button" role="menuitemradio" aria-checked={settings.theme === value}
            onClick={event => { settings.setTheme(settings.theme === 'dark' ? 'light' : 'dark'); focusOther(event.currentTarget); }}>{tr(value === 'light' ? 'Light' : 'Dark')}</button>)}</span></div>
      <div className={styles.divider} role="separator"/>
      {funds && <button type="button" role="menuitem" className={styles.item} onClick={choose(() => { openAddFunds(); closeDrawer(); }, true)}>{tr('Add funds')}</button>}
      {/* Switch wallet switches: to the other ecosystem's connected wallet, or through the existing connection flow for it (a cancel or a refusal
          keeps the wallet shown). The wallets of this browser and of the account are still managed on Credentials, in the navigation. */}
      <button type="button" role="menuitem" className={styles.item} disabled={wallet.connectBusy || !wallet.switchWallet}
        onClick={choose(() => wallet.switchWallet?.(), true)}>{tr('Switch wallet')}</button>
      <button type="button" role="menuitem" className={styles.item} onClick={choose(() => setSettingsTab('general'))}>{tr('My account')}</button>
      {/* The existing Privacy and memory page, which says what this deployment keeps (nothing, where learning is not enabled). */}
      <button type="button" role="menuitem" className={styles.item} onClick={choose(() => setSettingsTab('privacy'))}>{tr('Privacy & memory')}</button>
      <button type="button" role="menuitem" className={styles.item} onClick={choose(() => setSettingsTab('support'))}>{tr('Support')}</button>
      <div className={styles.divider} role="separator"/>
      <button type="button" role="menuitem" className={styles.item} disabled={settings.disconnectDisabled}
        title={tr(settings.signedIn ? 'End your FloFi session on this device and disconnect your wallet. Your account, wallets and history are kept.'
          : 'Clear this app’s wallet connection. Wallet permissions are managed in your wallet.')}
        onClick={choose(settings.disconnect)}>{tr(sessionLabel)}</button>
    </div>, card.current?.closest('[data-appv2]') ?? document.body)}

    {/* Closed by the person: focus returns to what opened it (FRONTEND-UX-6f: the Portfolio's link too), or to this menu's button. */}
    {settingsTab && <SettingsDialog tab={settingsTab} setTab={setSettingsTab} close={() => { closeAccount(); returnFromAccount(trigger.current); }}
      settings={settings} wallet={wallet} wallets={wallets} page={page} closeDrawer={closeDrawer} host={card.current?.closest<HTMLElement>('[data-appv2]') ?? null}/>}

    {/* Wallet attention is the page's, not the sidebar's: the wallet on another network than the workflow's (with the existing user-driven
        switch), a provider that failed, and the wallet's own error. Shown above the page on every width, sidebar open or not. */}
    {attention && (wallet.networkAttention || wallet.providerError || wallet.error) && createPortal(<>
      {wallet.networkAttention && <p className={styles.attention} role="status"><span>{tr('Your wallet is on {0}. Switch to {1} to continue.', tr(wallet.networkAttention.current), tr(wallet.networkAttention.target))}</span>
        <button type="button" className={styles.pill} onClick={wallet.networkAttention.switchNetwork} disabled={wallet.networkAttention.busy}>{tr('Switch to {0}', tr(wallet.networkAttention.target))}</button></p>}
      {wallet.providerError && <p className={styles.attention} role="status"><span>{tr(wallet.providerError)}</span></p>}
      {wallet.error && <p className={styles.attention} data-tone="error" role="alert"><span>{tr('Wallet: ')}{tr(...wallet.error)}</span></p>}
    </>, attention)}
  </>;
}

/**
 * The connected wallet's own mark: the icon its provider announced (EIP-6963 / Wallet Standard metadata, already resolved by the header, the
 * same image the header's provider chip draws); the FloFi symbol for the account's FloFi Wallet (which announces none); the neutral wallet
 * glyph when a wallet supplies no icon, and while no wallet is shown. Never a drawn brand of another wallet.
 */
function Avatar({ wallet }: { wallet: TopBarWalletView['active'] }) {
  const floFi = Boolean(wallet && !wallet.providerIcon && floFiWalletProviderKey(wallet.ecosystem, wallet.address));
  return <span className={styles.avatar} data-mark={wallet?.providerIcon ? 'provider' : floFi ? 'flofi' : undefined} aria-hidden="true">
    {wallet?.providerIcon ? <img src={wallet.providerIcon} alt="" width={20} height={20}/>
      : floFi ? <><img className={styles.markLight} src="/brand/flofi-symbol-light.svg" alt="" width={20} height={19}/>
        <img className={styles.markDark} src="/brand/flofi-symbol-dark.svg" alt="" width={20} height={19}/></>
        : <Icon size={16}>{paths.wallet}</Icon>}</span>;
}
