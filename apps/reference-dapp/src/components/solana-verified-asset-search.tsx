// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/** Search the current Jupiter verified catalog; pinned shortcuts never masquerade as a full catalog. */
import { useEffect, useState, type ReactNode } from 'react';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { hasRegisteredMark } from '../domain/asset-identity';
import { loadSolanaAssetCatalog } from '../app/solana-asset-catalog-action';
import { searchSolanaCatalog, registerSolanaDisplayCatalog, type SolanaAssetCatalog, type SolanaCatalogAsset } from '../domain/solana-asset-catalog';
import { ProviderLogo, TokenBrandIcon } from './brand-icon';
import type { AssetSearchCopy } from './asset-search';

/**
 * The search itself, for this component and for any other presentation of it (APPV2's token selector): the verified catalog, read when the
 * search opens and again on `retry`, narrowed by `query` to at most 12 results. A result's reference is `SOL` or `mint@decimals`.
 */
export function useSolanaVerifiedSearch(query: string, accept?: (asset: SolanaCatalogAsset) => boolean) {
  const [catalog, setCatalog] = useState<SolanaAssetCatalog | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setStatus('loading');
    void loadSolanaAssetCatalog().then(result => { if (!active) return; if (result.ok) { registerSolanaDisplayCatalog(result.catalog); setCatalog(result.catalog); setStatus('ready'); } else setStatus('unavailable'); })
      .catch(() => { if (active) setStatus('unavailable'); });
    return () => { active = false; };
  }, [attempt]);
  // P01: an operation offers only what it can run (a swap selector leaves out Token-2022 mints); the catalog itself is unchanged.
  const results = status === 'ready' ? searchSolanaCatalog(accept ? catalog!.assets.filter(accept) : catalog!.assets, query).slice(0, 12) : [];
  return { status, catalog, results, retry: () => setAttempt(n => n + 1) };
}
export const solanaReference = (token: { readonly native: boolean; readonly mint: string; readonly decimals: number }) => token.native ? 'SOL' : `${token.mint}@${token.decimals}`;
export function SolanaVerifiedAssetSearch({ selected, onSelect, copy, accept }: {
  selected: string | undefined; onSelect(symbol: string): void; copy: AssetSearchCopy; accept?: ((asset: SolanaCatalogAsset) => boolean) | undefined;
}): ReactNode {
  const [query, setQuery] = useState('');
  const { status, catalog, results, retry } = useSolanaVerifiedSearch(query, accept);
  return <>
    <label className="composer-stock-search"><span className="composer-bridge-picker-heading">{copy.heading}</span>
      <input type="search" aria-label={copy.searchLabel} placeholder={copy.placeholder} autoComplete="off" spellCheck={false} maxLength={64}
        value={query} onChange={event => setQuery(event.target.value)}/></label>
    {status === 'loading' ? <p className="composer-stock-status" role="status">{copy.loading}</p>
      : status === 'unavailable' ? <p className="composer-stock-status" role="status">{copy.unavailable} <button type="button" onClick={retry}>{copy.retry}</button></p>
      : !results.length ? <p className="composer-stock-status" role="status">{copy.empty}</p>
      : <ul className="composer-stock-results" aria-label={copy.results}>
        {results.map(token => <li key={token.native ? 'native' : token.mint}><button type="button" className="composer-stock-option" aria-pressed={(token.native ? selected === 'SOL' : selected === `${token.mint}@${token.decimals}`)}
          data-selected={(token.native ? selected === 'SOL' : selected === `${token.mint}@${token.decimals}`) || undefined} onClick={() => onSelect(token.native ? 'SOL' : `${token.mint}@${token.decimals}`)}>
          <span className="composer-stock-mark" aria-hidden="true">{token.logoUrl && !hasRegisteredMark(SOLANA_MAINNET_CHAIN, token.native ? null : token.mint) ? <ProviderLogo mark={{ kind: 'logo', src: token.logoUrl, fallback: { kind: 'monogram', text: token.symbol.slice(0, 2), hue: 160 } }}/> : <TokenBrandIcon symbol={token.symbol} network={SOLANA_MAINNET_CHAIN} address={token.native ? undefined : token.mint}/>}</span>
          <span>{token.symbol}</span>
          <span className="composer-stock-name numeric">{token.native ? 'Native SOL' : `${token.mint.slice(0, 4)}…${token.mint.slice(-4)}`}</span>
        </button></li>)}
      </ul>}
    {status === 'ready' && catalog!.excludedRecords > 0 && <p className="composer-stock-status">{copy.excluded?.(catalog!.excludedRecords)}</p>}
    {status === 'ready' && !query.trim() && <p className="composer-stock-status">{copy.total(catalog!.assets.length)}</p>}
  </>;
}
