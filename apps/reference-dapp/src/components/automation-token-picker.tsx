// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * The token field of an automation, the same on the Automations page and on the Canvas's Automation card: a network, a search by name, symbol or
 * address, and the exact token the person chose, always with its address. FloFi never chooses one: names and symbols repeat, so every result says its
 * address, and a pasted EVM address waits for its network. Read-only (`state/automation-tokens.ts`); no wallet is involved.
 *
 * `TokenRouteNote` says whether FloFi can prepare this exact swap now, and offers a price alert when it cannot.
 */
import { useId, useRef, useState } from 'react';
import { Waiting } from '../appv2/waiting';
import { truncateDecimal } from '../automations/decimal';
import { usd } from '../automations/explain';
import { addressKind, sameToken, TOKEN_NETWORKS, tokenNetwork, WATCH_MAX, type AutomationToken, type TokenNetwork } from '../domain/automation-token';
import { unavailableText } from '../domain/market-intelligence-chat';
import { useLocale } from '../i18n/locale';
import { useTokenFacts, useTokenSearch, type TokenRouteState } from '../state/automation-tokens';
import { NetworkBrandIcon, TokenBrandIcon } from './brand-icon';
import styles from './automation-token-picker.module.css';

const short = (address: string) => address.startsWith('0x') ? `${address.slice(0, 6)}…${address.slice(-4)}` : `${address.slice(0, 4)}…${address.slice(-4)}`;
function Mark({ token }: { token: AutomationToken }) {
  const { chain, label } = tokenNetwork(token.network)!;
  return <span className={styles.mark} aria-hidden="true"><TokenBrandIcon symbol={token.symbol ?? '—'} network={chain} address={token.mint}/><span className={styles.badge}><NetworkBrandIcon network={label}/></span></span>;
}
/** A token a watch already holds: its symbol, network and address, and its removal. */
export function TokenChip({ token, disabled = false, onRemove }: { token: AutomationToken; disabled?: boolean; onRemove(): void }) {
  const { t } = useLocale(), name = token.symbol ?? t('Token');
  return <span className={styles.chip} data-token={token.mint}><Mark token={token}/><span className={styles.text}><strong>{name}</strong>
    <span className={styles.meta} title={token.mint}>{t(tokenNetwork(token.network)!.label)} · {short(token.mint)}</span></span>
    <button type="button" className={styles.change} disabled={disabled} aria-label={t('Remove {0}', `${name} ${token.mint}`)} onClick={onRemove}>×</button></span>;
}

/** One exact token in a summary: its symbol, its network and its whole address, so two tokens with the same symbol are never confused. */
export function TokenIdentity({ token }: { token: AutomationToken }) {
  const { t } = useLocale();
  return <p className={styles.identity} data-token={token.mint}><strong>{token.symbol ?? t('Token')}</strong> · {t(tokenNetwork(token.network)!.label)} <span className={styles.address}>{token.mint}</span></p>;
}

export function AutomationTokenPicker({ value, onChange, taken = [], disabled = false, initialNetwork = 'solana' }: { value: AutomationToken | null; onChange(token: AutomationToken | null): void;
  /** Tokens already in the same watch: shown as chosen, never added twice. */
  taken?: readonly AutomationToken[]; disabled?: boolean; initialNetwork?: TokenNetwork }) {
  const { t, language } = useLocale(), status = useId(), input = useRef<HTMLInputElement | null>(null), change = useRef<HTMLButtonElement | null>(null);
  const [network, setNetwork] = useState<TokenNetwork>(value?.network ?? initialNetwork), [query, setQuery] = useState('');
  const search = useTokenSearch(network, value ? '' : query), facts = useTokenFacts(value);
  const typed = addressKind(query), needsNetwork = typed === 'EVM' && network === 'solana';
  // A Solana mint names its network by itself; an EVM address does not, so its network is the person's to choose.
  const type = (text: string) => { setQuery(text); if (addressKind(text) === 'SOLANA') setNetwork('solana'); };
  if (value) {
    const price = facts && facts.priceUsd !== null ? truncateDecimal(facts.priceUsd.toFixed(18), 18) : null;
    return <div className={styles.picker}><div className={styles.chosen} data-token={value.mint}>
      <Mark token={value}/>
      <span className={styles.text}><strong>{value.symbol ?? t('Token')}</strong><span className={styles.meta}>{t(tokenNetwork(value.network)!.label)}</span><span className={styles.address}>{value.mint}</span></span>
      <button ref={change} type="button" className={styles.change} disabled={disabled} onClick={() => { onChange(null); requestAnimationFrame(() => input.current?.focus()); }}>{t('Change')}</button>
    </div>
    {price && <p className={styles.note} role="status">{t('CoinGecko reference price')}: {usd(price)}{facts!.stale ? ` · ${t('may be out of date')}` : ''}</p>}
    </div>;
  }
  const label = t(tokenNetwork(network)!.label);
  const note = needsNetwork ? t('Choose the network of this address.') : typed === 'SOLANA' && network !== 'solana' ? t('This is a Solana address. Choose Solana to find its token.') : search.status === 'loading' ? t('Searching tokens…')
    : search.status === 'unavailable' ? unavailableText(search.code, language) : search.status === 'ready' && !search.matches.length ? t('No token with market data was found on {0}.', label)
      : search.status === 'ready' ? t(search.matches.length > 1 ? 'Names and symbols can repeat. Check the address before you choose.' : 'One token found. Check its address before you choose.') : null;
  return <div className={styles.picker}>
    <div className={styles.controls}>
      <select className={styles.control} aria-label={t('Token network')} value={network} disabled={disabled} onChange={event => setNetwork(event.currentTarget.value as TokenNetwork)}>
        {TOKEN_NETWORKS.map(item => <option key={item.key} value={item.key}>{t(item.label)}</option>)}</select>
      {/* Enter never submits the form around the field: a token is only ever chosen from the list. */}
      <input ref={input} type="search" className={styles.control} aria-label={t('Search by name, symbol or address')} aria-describedby={status} placeholder={t('Search by name, symbol or address')}
        value={query} maxLength={60} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={disabled} onChange={event => type(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/>
    </div>
    <p id={status} className={styles.note} role="status">{note}{search.status === 'unavailable' && <> <button type="button" className={styles.change} onClick={search.retry}>{t('Try again')}</button></>}</p>
    {search.matches.length > 0 && <ul className={`${styles.results} nowheel`} aria-label={t('Tokens found')}>{search.matches.map(({ token, name }) => {
      const added = taken.some(item => sameToken(item, token)), symbol = token.symbol ?? t('Token');
      return <li key={token.mint}><button type="button" className={styles.option} disabled={disabled || added} title={token.mint} data-token={token.mint}
        aria-label={`${symbol}${name ? `, ${name}` : ''}, ${label}, ${token.mint}`} onClick={() => { setQuery(''); onChange(token); /* The pressed result goes away: the keyboard stays with the chosen token. */ requestAnimationFrame(() => change.current?.focus()); }}>
        <Mark token={token}/><span className={styles.text}><strong>{symbol}</strong><span className={styles.meta}>{name && name !== symbol ? `${name} · ` : ''}{label} · {short(token.mint)}</span></span>
        {added && <span className={styles.meta}>{t('Added')}</span>}</button></li>;
    })}</ul>}
  </div>;
}

/** The tokens of a daily watch beside its listed assets: up to three subjects in all, each removable, one search open at a time. */
export function WatchTokens({ tokens, listed, disabled = false, onChange }: { tokens: readonly AutomationToken[]; /** How many listed assets the watch already reports. */ listed: number;
  disabled?: boolean; onChange(tokens: readonly AutomationToken[]): void }) {
  const { t } = useLocale(), [open, setOpen] = useState(false), full = tokens.length + listed >= WATCH_MAX, field = useRef<HTMLDivElement | null>(null);
  // The pressed control (a result, a token's removal) goes away: the keyboard goes on from this field's next one, the search or the last token.
  const change = (next: readonly AutomationToken[]) => { onChange(next); requestAnimationFrame(() => (field.current?.querySelector<HTMLElement>('input, [data-add-token]')
    ?? [...field.current?.querySelectorAll<HTMLElement>('button') ?? []].at(-1))?.focus()); };
  return <div ref={field} className={styles.watch}>
    {tokens.map(token => <TokenChip key={`${token.network}:${token.mint}`} token={token} disabled={disabled} onRemove={() => change(tokens.filter(item => !sameToken(item, token)))}/>)}
    {full ? <p className={styles.note}>{t('A watch reports up to 3 assets. Remove one to add another.')}</p>
      : open ? <AutomationTokenPicker value={null} taken={tokens} disabled={disabled} onChange={token => { if (token) { setOpen(false); change([...tokens, token]); } }}/>
        : <button type="button" data-add-token="" className={styles.add} disabled={disabled} onClick={() => { setOpen(true); requestAnimationFrame(() => field.current?.querySelector<HTMLElement>('input')?.focus()); }}>{t('Add another token')}</button>}
  </div>;
}

/** The live route of a token purchase or sale, in plain words. `onAlert` turns the automation into a price alert, which needs no route. */
export function TokenRouteNote({ route, onAlert }: { route: TokenRouteState & { retry(): void }; onAlert?: (() => void) | undefined }) {
  const { t } = useLocale();
  if (route.status === 'idle') return null;
  if (route.status === 'checking') return <p className={styles.note} role="status"><Waiting like={t('Route available now: about {0} {1}. Each proposal is quoted again.', '0.000000', 'USDC')}>{t('Checking a live route…')}</Waiting></p>;
  if (route.status === 'ready') return <p className={styles.note} role="status" data-route="ready">{t('Route available now: about {0} {1}. Each proposal is quoted again.', route.expected, route.symbol)}</p>;
  return <div className={styles.refusal} role="status" data-route="unavailable"><p>{t(route.text)} {t(route.temporary ? 'The route was not checked.' : 'A price alert still works.')}</p>
    <span className={styles.actions}>{route.temporary && <button type="button" className={styles.change} onClick={route.retry}>{t('Try again')}</button>}
      {onAlert && <button type="button" className={styles.change} onClick={onAlert}>{t('Create a price alert instead')}</button>}</span></div>;
}
