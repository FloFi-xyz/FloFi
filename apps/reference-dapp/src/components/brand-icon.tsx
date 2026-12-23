// SPDX-License-Identifier: AGPL-3.0-only

import { useState, type CSSProperties } from 'react';
import { GLYPH_MARKS, assetIdentity, networkFallback, networkMark, type MonogramMark, type VisualMark } from '../domain/asset-identity';
import { ACTION_NAME_ICONS, ActionIcon } from './action-icon';
/**
 * Local brand images keep their own fills, gradients and colors, independent of theme. BUILD-BASE-001: marks come from the generic
 * identity resolver (`domain/asset-identity.ts`): a reviewed local mark, a provider logo its rule accepted for the exact asset, else a
 * deterministic monogram generated locally. Every image, local or remote, is replaced by that same monogram if it cannot be loaded; both
 * fill the same box, so nothing moves.
 */
function Monogram({ mark }: { mark: MonogramMark }) {
  return <span className="brand-icon-fallback brand-mark-monogram" data-mark="monogram" style={{ '--mark-hue': String(mark.hue) } as CSSProperties} aria-hidden="true">{mark.text}</span>;
}
const UNKNOWN: MonogramMark = Object.freeze({ kind: 'monogram', text: '?', hue: 0 });
/**
 * A provider logo: always an `<img>` (an SVG is never inlined, so no third-party markup or script reaches the page), sent without a
 * referrer, and replaced by its deterministic monogram if it cannot be loaded (missing, broken or blocked).
 */
export function ProviderLogo({ mark }: { mark: Extract<VisualMark, { kind: 'logo' }> }) {
  const [failed, setFailed] = useState(false);
  return failed ? <Monogram mark={mark.fallback}/> : <img className="brand-icon" data-mark="logo" src={mark.src} alt="" aria-hidden="true" draggable={false}
    referrerPolicy="no-referrer" loading="lazy" decoding="async" onError={() => setFailed(true)}/>;
}
/** A reviewed local mark (never inlined), replaced by the identity's deterministic monogram if the file is missing or cannot be decoded. */
export function LocalMark({ src, fallback }: { src: string; fallback: MonogramMark }) {
  const [failed, setFailed] = useState(false);
  return failed ? <Monogram mark={fallback}/> : <img className="brand-icon" data-mark="image" data-shape={GLYPH_MARKS.has(src) ? 'glyph' : undefined} src={src} alt=""
    aria-hidden="true" draggable={false} decoding="async" onError={() => setFailed(true)}/>;
}
function BrandMark({ mark, fallback }: { mark: VisualMark; fallback: MonogramMark }) {
  return mark.kind === 'image' ? <LocalMark key={mark.src} src={mark.src} fallback={fallback}/>
    : mark.kind === 'logo' ? <ProviderLogo key={mark.src} mark={mark}/> : <Monogram mark={mark}/>;
}
/**
 * `network` (a CAIP-2 chain or display name) and `address` (the exact token address on that network, e.g. an Aave reserve's underlying)
 * let the resolver bind the exact asset; without them only the symbol is known. Both are optional.
 */
export function TokenBrandIcon({ symbol, network, address }: { symbol: string; network?: string | null | undefined; address?: string | null | undefined }) {
  if (symbol === '—') return <Monogram mark={UNKNOWN}/>;
  const identity = assetIdentity({ symbol, network, address });
  return <BrandMark mark={identity.mark} fallback={identity.fallback}/>;
}
export function NetworkBrandIcon({ network }: { network: string }) {
  return <BrandMark mark={networkMark(network)} fallback={networkFallback(network)}/>;
}
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: a protocol named in an AI reply's visual block: its reviewed local mark where FloFi ships one that reads on
 * both themes (the landing's protocol marks, public/brand/site/source.md; Uniswap reuses the verified UNI mark; Aave's site mark is white-only, so
 * Aave gets the monogram), else a monogram generated from the name. Never a URL.
 */
const PROTOCOL_MARKS: readonly (readonly [RegExp, string])[] = [[/\bjupiter\b/i, '/brand/site/protocol-jupiter.svg'], [/\borca\b/i, '/brand/site/protocol-orca.png'],
  [/\buniswap\b/i, '/brand/crypto/tokens/uni.svg'], [/\brelay\b/i, '/brand/site/protocol-relay.svg']];
/** A generated monogram for a label (BUILD-FLOFI-COPILOT-PRESENTATION-001: a token in an AI reply that is not one of FloFi's exact assets). */
export function LabelMonogram({ label, seed }: { label: string; seed?: string | undefined }) {
  const mark = networkFallback(seed ?? label);
  return <Monogram mark={{ ...mark, text: networkFallback(label).text }}/>;
}
export function ProtocolBrandIcon({ name }: { name: string }) {
  const src = PROTOCOL_MARKS.find(([pattern]) => pattern.test(name))?.[1], fallback = networkFallback(name);
  return src ? <LocalMark src={src} fallback={fallback}/> : <Monogram mark={fallback}/>;
}
/** MASTER-003 P10: the integrations a structured action can name, each by the start of the name its step states ("Uniswap V3", "Jupiter Lend", "LI.FI · Across"). */
const INTEGRATIONS = ['Uniswap', 'Jupiter', 'Aave', 'Orca', 'Relay', 'Across', 'Mayan', 'Kamino', 'LI.FI', 'LayerZero', '0x', 'CoW Protocol'] as const;
/** The integration a step's own provider names; undefined for a router still comparing routes, a wallet send or a name FloFi does not know. */
export const integrationOf = (provider: string | null | undefined) => INTEGRATIONS.find(label => provider === label || provider?.startsWith(`${label} `));
/** The marks their owners draw in one light colour (sources: public/brand/site/source.md): here they keep a dark ground, so they read in both themes. */
const ON_DARK: Readonly<Partial<Record<(typeof INTEGRATIONS)[number], string>>> = Object.freeze({ Aave: '/brand/site/protocol-aave.svg', Across: '/brand/site/protocol-across.svg',
  Mayan: '/brand/site/protocol-mayan.svg', Kamino: '/brand/site/protocol-kamino.svg', 'LI.FI': '/brand/site/protocol-lifi.svg', LayerZero: '/brand/site/protocol-layerzero.svg',
  'CoW Protocol': '/brand/site/protocol-cow.svg' });
/**
 * MASTER-003 P10: the mark beside a structured action in the chat (a plan step, a Review step, a confirmed change). `provider` is what the step itself states: its own protocol,
 * or the route its bridge was given; never a word of a message. A step with no protocol (a wallet send), or whose route is not selected yet, shows its action's own icon.
 * An integration FloFi ships no file for (0x) has the registry's monogram. Decorative (the name is written beside it) and local: no request leaves FloFi.
 */
export function ProviderMark({ provider, action }: { provider: string | null | undefined; action: string }) {
  const name = integrationOf(provider);
  const onDark = name && ON_DARK[name];
  return <span className="provider-mark" data-provider={name ?? 'none'} data-ground={onDark ? 'dark' : undefined} aria-hidden="true">{!name ? <ActionIcon action={ACTION_NAME_ICONS[action] ?? 'action'}/>
    : onDark ? <LocalMark src={onDark} fallback={networkFallback(name)}/> : <ProtocolBrandIcon name={name}/>}</span>;
}
