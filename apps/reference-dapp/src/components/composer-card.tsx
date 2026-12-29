// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { displayTokenAmount } from '../domain/token-amount-display';
import { useLocale } from '../i18n/locale';

import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { buildEstimateFailureMessage, buildEstimateFailureReference, quoteOnlyEstimateMessage } from '../domain/build-estimate';
import { useDisplayPrices, useLiveQuote } from '../state/build-estimate';
import { Handle, Position } from '@xyflow/react';
import type { composerSummary, composerNodeState } from '../domain/composer-presentation';
import type { Command } from '../domain/commands';
import { BatchPaymentFields, type BatchPaymentCardData } from './batch-payment-fields';
import { ActionIcon, ACTION_NAME_ICONS } from './action-icon';
import { TRANSFER_MESSAGE_MAX, TRANSFER_MESSAGE_PROBLEM_TEXT, transferMessageProblem } from '../domain/transfer-message';
import { TokenBrandIcon, NetworkBrandIcon } from './brand-icon';
import { lazy, Suspense, cloneElement, createContext, isValidElement, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { PoolPriceRange, usablePercent, usePoolPriceRange, type PoolPricePreset } from './pool-price-range';
import { TokenAmountInput } from './token-amount-input';
import { usePoolContributionInputs } from './canvas-card-inputs';
import { LiveField } from '../state/live-field';
import { SOLANA_MAINNET_CHAIN, type AssetClass, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import type { SolanaCatalogAsset } from '../domain/solana-asset-catalog';
import { featuredStockSymbols, ROBINHOOD_CHAIN, ROBINHOOD_NETWORK } from '../domain/asset-catalogs';
import { networkIdentity } from '../domain/network-registry';
import { operationWalletAddress, operationWalletEcosystem } from '../domain/wallet-inventory';
import type { CryptoSelection } from '../domain/crypto-action-picker';
import { SolanaVerifiedAssetSearch } from './solana-verified-asset-search';
import { universalKeyOfCanvasLabel } from '../domain/universal-bridge-authoring';
import { COMPLETE_TYPED_AMOUNT } from '../domain/canvas-action-setup';
/** How long a valid typed amount rests before it applies by itself (Enter or leaving the card applies at once). BUILD-FLOFI-RELIABILITY-FIX-001 (P03): 300 ms (was 1.2 s), and Simulate applies a ready draft at once. */
export const AUTO_APPLY_PAUSE_MS = 300;
import { UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { AssetSearch } from './asset-search';
import { LendingReservePicker, solanaMarketName, type LendingPickerData } from './lending-card-picker';
import { useRevealPanel } from './canvas-panel-reveal';
import { ProposalReviewArtifact } from './proposal-review';
import { usdAmount, usdLine, type UsdLine } from '../domain/usd-estimate';
import { displayPriceAsset } from '../domain/price-assets';
import { parseTokenAmount } from '../domain/jupiter-authoring';
import type { CanvasCardParam } from '../domain/canvas-card-summary';
import type { CardStatus } from '../domain/editor-overview';
import type { CanvasNodeExecution } from '../domain/canvas-execution';
import { takenFromBalance } from '../state/balance-picks';
import { CanvasExecutionBadge } from './canvas-execution-badge';

export type CanvasAmountEditor = { value: string; changed: boolean; canApply: boolean; formId?: string; onChange(value: string): void; onReview(): string | null; onApply(): void; onCancel?: () => void;
  /**
   * P0 workflow execution: false for a card just added from the toolbox. Applying it turns the draft card into a new step (a new Canvas node),
   * which would move focus away while the owner is still typing, so only Enter, leaving the card or Simulate applies it (never the typing pause).
   */
  autoApply?: boolean;
  /** P03: that card is a new step which is not in the workflow yet. Once it is complete Simulate is available and adds it, so nothing asks for Enter. */
  newStep?: boolean;
  /** P03: a new card the chat drafted while more of its cards wait behind it: once complete it applies like a saved one, so the next card opens. */
  queued?: boolean;
  /** P03: false while Simulate is held, whatever this card's own edit is: the card then does not say that Simulate applies it. */
  simulates?: boolean;
  /**
   * BUILD-FIX-UX-001: Enter (or leaving the card) applies a valid draft to the editable workflow — no Review/Apply step for an ordinary
   * amount. Returns the validation message; an invalid draft never changes the workflow. Not authorization (see `commitCanvasAmount`).
   * `pause` (P03): the typing pause applied it and the owner is still in the field, so its repeated commits stay one undo.
   */
  onCommit?: (pause?: boolean) => string | null;
  /** Why the draft cannot apply yet (an unavailable network or bridge pair), or null. */
  blocked?: string | null };
export function supplyReviewFormId(nodeId: string) { return `composer-supply-review-${nodeId}`; }

export function poolReviewFormId(nodeId: string) { return `composer-pool-review-${nodeId}`; }
/** Route existing liquidity edit proposals to their card; no new authoring commands. */
export function poolProposalTarget(command: Command): string | null {
  if (command.type === 'SET_CRYPTO_ACTION' && command.input.selection.action === 'pool') return command.nodeId;
  return ['SET_LIQUIDITY', 'SET_UNISWAP_LIQUIDITY', 'SET_SOLANA_LIQUIDITY'].includes(command.type) && 'nodeId' in command ? command.nodeId : null;
}

/**
 * Contributions supply both assets together; only conversions show direction. BUILD-SOLANA-MAINNET-001 (requirement C): on a Swap card the same
 * arrow, unchanged in place and look, is the control that exchanges From and To (`onInvert`); elsewhere it stays decorative.
 */
function ValuePair({ relationship, className = '', onInvert, children }: { relationship: 'directional' | 'contribution'; className?: string; onInvert?: (() => void) | undefined; children: ReactNode }) {
  const { t: tr } = useLocale();
  const arrow = <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14m-5-5 5 5 5-5"/></svg>;
  return <div className={`composer-value-pair${className ? ` ${className}` : ''}`} data-relationship={relationship}>
    {children}
    {relationship === 'directional' && (onInvert
      ? <button type="button" className="composer-value-arrow composer-value-invert nodrag nopan" aria-label={tr('Switch From and To tokens')} title={tr('Switch From and To tokens')}
        onClick={onInvert}>{arrow}</button>
      : <span className="composer-value-arrow" aria-hidden="true">{arrow}</span>)}
  </div>;
}

/** `network` adds the network badge; `markNetwork` only binds the token's identity to its network (picker options carry no badge). */
export function TokenChip({ symbol, network, markNetwork, address }: { symbol: string; network?: string; markNetwork?: string; address?: string | undefined }) {
  const { t: tr } = useLocale();
  return <span className="composer-token-chip">
    <span className="composer-token-avatar" data-token={symbol}>
      <TokenBrandIcon symbol={symbol} network={network ?? markNetwork} address={address}/>
      {/* The badge names the network without its chain number (board 16 §9); the icon still resolves from the network as given. */}
      {network !== undefined && <span className="composer-network-badge" role="img" aria-label={tr(`${network.replace(/ \(\d+\)$/, '')} network`)} title={network.replace(/ \(\d+\)$/, '')}><NetworkBrandIcon network={network}/></span>}
    </span>
    <span className="composer-amount-token" title={symbol}>{symbol}</span>
  </span>;
}

type TokenPickerControl = { label: string; expanded: boolean; controls: string; title?: string; onToggle(trigger: HTMLButtonElement): void };
function TokenPill({ symbol, network, picker, address }: { symbol: string; network: string; picker: TokenPickerControl; address?: string | undefined }) {
  const { t: tr } = useLocale();
  return <button type="button" className="composer-token-chip composer-equity-pill composer-token-pill nodrag nopan" aria-label={tr(picker.label)} aria-expanded={picker.expanded} aria-controls={picker.controls} title={tr(picker.title)}
    onClick={event => { event.stopPropagation(); picker.onToggle(event.currentTarget); }} onKeyDown={event => event.stopPropagation()}>
    <TokenChip symbol={symbol} network={network} address={address}/>
    <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4 3 3 3-3"/></svg>
  </button>;
}

function TokenPicker({ symbol, network, options, onChange }: { symbol: string; network: string; options: readonly string[]; onChange(symbol: string): void }) {
  const { t: tr } = useLocale();
  const name = useId();
  const listRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => { listRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus(); }, []);
  return <fieldset ref={listRef} className="composer-stock-options composer-token-options">
    <legend className="sr-only">{tr("Choose token on ")}{network}</legend>
    {options.map(option => <label key={option} className="composer-stock-option" data-selected={option === symbol || undefined}>
      <input className="sr-only" type="radio" name={name} value={option} aria-label={option} checked={option === symbol} onChange={() => onChange(option)}/>
      <TokenChip symbol={option} markNetwork={network}/>
      <svg className="composer-stock-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
    </label>)}
  </fieldset>;
}

/**
 * V2-UX-TRANSFERS-002: a Send card's optional private message. It is never part of the workflow or the transaction: it is kept with the sender's
 * transfer in FloFi, read only by the sender and, once the transfer is confirmed, by the recipient. `available`: whether this deployment keeps
 * private messages (null while unknown); where it does not, the field says so and a transfer carrying a message is not sent.
 */
export type CardMessage = { value: string; available: boolean | null; onChange(value: string): void };
function MessageField({ message }: { message: CardMessage }) {
  const { t: tr } = useLocale();
  const id = useId(), problem = message.value.trim() ? transferMessageProblem(message.value) : null;
  const note = problem ? TRANSFER_MESSAGE_PROBLEM_TEXT[problem] : message.available === false
    ? 'Private messages are not available on this deployment yet. A transfer with a message is not sent.'
    : 'Only you and the recipient can read it in FloFi. Never written on the blockchain.';
  return <div className="composer-message nodrag nopan" onClick={event => event.stopPropagation()}>
    <label htmlFor={id} className="composer-message-label">{tr('Private message (optional)')}</label>
    <input id={id} className="composer-message-input" type="text" autoComplete="off" maxLength={TRANSFER_MESSAGE_MAX + 40} value={message.value}
      placeholder={tr('e.g. Payment for your notebook')} aria-invalid={problem ? true : undefined} aria-describedby={`${id}-note`}
      onChange={event => message.onChange(event.target.value)}/>
    <span id={`${id}-note`} className={problem || message.available === false ? 'composer-recipient-error' : 'composer-message-note'}>{tr(note)}</span>
  </div>;
}

/** UX-001: the Send card's destination, on the card itself. It edits only the draft of the transfer's one canonical `recipient`. */
/** `changed`: the owner typed a recipient on this card that is not applied yet (P0 workflow execution: it applies directly, like the amount). */
export type CardRecipient = { value: string; placeholder: string; ownerOnly: boolean; status: 'valid' | 'required' | 'invalid'; changed?: boolean; onChange(value: string): void };
function RecipientField({ recipient, formId, onCommit, onLeave }: { recipient: CardRecipient; formId?: string | undefined; onCommit?: (() => void) | undefined;
  onLeave?: ((event: FocusEvent<HTMLElement>) => void) | undefined }) {
  const { t: tr } = useLocale();
  const id = useId();
  // P0 workflow execution: Enter in the To field (or leaving the card) applies the Send like its amount; no Review/Apply proposal.
  return <div className="composer-recipient nodrag nopan" onClick={event => event.stopPropagation()} onBlur={onLeave}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter' && onCommit && !formId) { event.preventDefault(); onCommit(); } }}>
    <label htmlFor={id}>{tr('To')}</label>
    <input id={id} className="composer-recipient-input numeric" type="text" inputMode="text" autoComplete="off" spellCheck={false} maxLength={128}
      value={recipient.value} placeholder={tr(recipient.placeholder)} readOnly={recipient.ownerOnly} form={formId}
      title={tr(recipient.ownerOnly ? 'This network sends only to your connected wallet.' : 'Paste or type the destination wallet address')}
      aria-invalid={recipient.status === 'invalid' || undefined} aria-describedby={recipient.status === 'invalid' ? `${id}-error` : undefined}
      onChange={event => recipient.onChange(event.target.value)}/>
    {recipient.status === 'invalid' && <span id={`${id}-error`} className="composer-recipient-error">{tr('Enter a valid recipient address for this network.')}</span>}
  </div>;
}

/**
 * BUILD-FLOFI-MAINNET-EXEC-002: a Bridge card's "Destination wallet", under its networks. Empty = the owner's own wallet of the destination
 * ecosystem, filled automatically (`auto`: "Solana · Phantom · 8xY…k2P", its full address as the title); several wallets of that ecosystem are
 * offered to choose from (`candidates`); any public address of the destination network may be typed instead. Only public addresses: never a key.
 */
export type CardDestination = { network: string; value: string; auto: string | null; autoAddress: string | null;
  candidates: readonly { readonly address: string; readonly label: string }[];
  /**
   * BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: `loading` = the account's wallets are still being read (never shown as missing).
   * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: `unavailable` = they could not be read after FloFi's own retry (never "you have none").
   */
  status: 'valid' | 'loading' | 'choose' | 'required' | 'unavailable' | 'invalid' | 'wrong-ecosystem'; placeholder: string; changed?: boolean; onChange(value: string): void;
  /** The kind of wallet the destination needs ('Solana' or 'EVM'), named in the warning so the owner knows which wallet to bring. */
  ecosystem?: 'Solana' | 'EVM';
  /** BTC-NATIVE-001: the field's own label ("Bitcoin address"); default "Destination wallet". */
  label?: string;
  /** BTC-NATIVE-001: the field's own messages (English catalog keys) for these states, in place of the generic ones. */
  messages?: Partial<Record<'required' | 'invalid' | 'wrong-ecosystem', string>>;
  /** BTC-NATIVE-001: the candidates are offered as buttons while the field is empty (named by `candidatesLabel`), not only as suggestions. */
  offerCandidates?: { readonly label: string };
  /** Connect a wallet of the destination ecosystem in this page (the existing wallet connection; it signs nothing). Rejects when none connected. */
  onConnect?: (() => Promise<void>) | undefined;
  /** The account's wallets could not be read: read them again (one new bounded read; nothing is connected or signed). */
  onRetry?: (() => void) | undefined };
/**
 * BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: the field's visual state. `attention` (amber): a required wallet is missing or a choice is
 * pending; `error` (red): the typed address is invalid or of the wrong network; `loading`: wallets are still being read; otherwise normal.
 * Simulate stays blocked for `attention` and `error` (and `loading`) by the shared gate; the colour only repeats what the text says.
 */
export const destinationFieldState = (status: CardDestination['status']): 'normal' | 'attention' | 'error' | 'loading' =>
  status === 'invalid' || status === 'wrong-ecosystem' ? 'error' : status === 'choose' || status === 'required' || status === 'unavailable' ? 'attention'
    : status === 'loading' ? 'loading' : 'normal';
/**
 * Review round 2: with several wallets to choose from (`choose`) each one is a visible button that fills the field (the datalist stays as a
 * typing convenience). A destination drafted on its own (no amount draft, whose own form already says so) says that Simulate applies it, with
 * Cancel (`onCancel`: the card's existing cancel, which clears the recipient draft). `aria-describedby` names only elements that are rendered.
 */
export function DestinationField({ destination, onCommit, onLeave, onCancel, pending = false, simulates = true }: { destination: CardDestination; /** False while Simulate is held. */ simulates?: boolean | undefined; onCommit?: (() => void) | undefined;
  onLeave?: ((event: FocusEvent<HTMLElement>) => void) | undefined; onCancel?: (() => void) | undefined; pending?: boolean | undefined }) {
  const { t: tr } = useLocale();
  const id = useId(), list = `${id}-wallets`, note = `${id}-note`, hint = `${id}-hint`;
  const field = useRef<HTMLInputElement>(null);
  const ecosystem = destination.ecosystem ?? null, state = destinationFieldState(destination.status);
  // Frontend-UX review: a connection that did not happen says so (the owner can still type the address), and focus returns to the field.
  const [connectFailed, setConnectFailed] = useState(false);
  const connect = () => { setConnectFailed(false); void destination.onConnect?.().catch(() => setConnectFailed(true)).finally(() => field.current?.focus()); };
  const own = destination.status === 'required' || destination.status === 'invalid' || destination.status === 'wrong-ecosystem' ? destination.messages?.[destination.status] : undefined;
  const message = own ? tr(own, destination.network) : destination.status === 'invalid' ? tr('Enter a valid {0} address.', destination.network)
    : destination.status === 'wrong-ecosystem' ? tr('This is not a {0} address.', destination.network)
    : destination.status === 'choose' ? ecosystem ? tr('Choose which of your {1} wallets receives on {0}, or enter its public address.', destination.network, ecosystem)
      : tr('Choose one of your wallets or enter an address.')
    : destination.status === 'required' ? ecosystem ? tr('Required: a wallet that can receive on {0} ({1} address). Connect one or enter its public address.', destination.network, ecosystem)
      : tr('Enter the destination address on {0}.', destination.network)
    : destination.status === 'unavailable' ? destination.candidates.length
      ? tr('FloFi could not read which {1} wallets your account has for {0}. Choose one of your wallets, try again, or enter its public address.', destination.network, ecosystem ?? '')
      : destination.onConnect ? tr('FloFi could not read which {1} wallets your account has for {0}. Try again, connect one, or enter its public address.', destination.network, ecosystem ?? '')
      : tr('FloFi could not read which {1} wallets your account has for {0}. Try again, or enter its public address.', destination.network, ecosystem ?? '')
    : destination.status === 'loading' ? tr('Checking your wallets for {0}…', destination.network) : null;
  const automatic = !message && !destination.value && destination.auto ? destination.auto : null;
  const applying = pending && Boolean(onCommit), hinted = applying && state === 'normal' && simulates;
  const describedBy = [message || automatic ? note : null, hinted ? hint : null].filter(Boolean).join(' ') || undefined;
  // Enter applies only from the field itself: on a wallet button or on Cancel it keeps that button's own action. A chosen wallet fills the field
  // and returns focus to it (focus stays on the card, so choosing it does not leave the card).
  return <div className="composer-recipient composer-destination nodrag nopan" data-destination-state={state} onClick={event => event.stopPropagation()} onBlur={onLeave}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter' && onCommit && event.target === field.current) { event.preventDefault(); onCommit(); } }}>
    <label htmlFor={id}>{tr(destination.label ?? 'Destination wallet')}</label>
    <input ref={field} id={id} className="composer-recipient-input numeric" type="text" inputMode="text" autoComplete="off" spellCheck={false} maxLength={128}
      value={destination.value} placeholder={destination.auto ?? tr(destination.placeholder)} list={destination.candidates.length ? list : undefined}
      title={destination.value || destination.autoAddress || tr('Paste or type the destination wallet address')}
      aria-invalid={state === 'error' || undefined} aria-required={state === 'attention' || undefined} aria-describedby={describedBy}
      onChange={event => destination.onChange(event.target.value)}/>
    {destination.candidates.length > 0 && <datalist id={list}>{destination.candidates.map(candidate => <option key={candidate.address} value={candidate.address} label={candidate.label}/>)}</datalist>}
    {/* Frontend-UX review: one persistent polite live region, so a warning that appears or clears (a wallet resolved) is announced. */}
    <span className="composer-destination-live" role="status">
      {message ? <span id={note} className={state === 'error' ? 'composer-recipient-error' : state === 'attention' ? 'composer-destination-note composer-destination-warning' : 'composer-destination-note'}>
        {state === 'attention' || state === 'error' ? <span className="composer-destination-icon" aria-hidden="true">!</span> : null}{message}</span>
        : automatic ? <span id={note} className="composer-destination-note composer-destination-auto" title={destination.autoAddress ?? undefined}>{tr('Automatic: {0}', automatic)}</span> : null}
      {connectFailed && (destination.status === 'required' || destination.status === 'unavailable') && <span className="composer-destination-note">{tr('No wallet was connected. You can enter its public address instead.')}</span>}
    </span>
    {(destination.status === 'choose' || destination.status === 'unavailable' || destination.offerCandidates && !destination.value) && destination.candidates.length > 0
      && <div className="composer-destination-choices" role="group" aria-label={tr(destination.offerCandidates?.label ?? 'Your wallets')}>
      {destination.candidates.map(candidate => <button key={candidate.address} type="button" className="composer-destination-choice" title={candidate.address}
        onClick={() => { destination.onChange(candidate.address); field.current?.focus(); }}>{candidate.label}</button>)}</div>}
    {destination.onRetry && <button type="button" className="composer-destination-choice composer-destination-connect"
      onClick={() => { setConnectFailed(false); destination.onRetry?.(); field.current?.focus(); }}>{tr('Try again')}</button>}
    {(destination.status === 'required' || destination.status === 'unavailable') && destination.onConnect && <button type="button" className="composer-destination-choice composer-destination-connect"
      onClick={connect}>{ecosystem === 'Solana' ? tr('Connect a Solana wallet') : tr('Connect an EVM wallet')}</button>}
    {applying && <div className="composer-amount-actions composer-amount-direct">
      {hinted && <span id={hint} className="composer-amount-hint">{tr('Simulate applies this change')}</span>}
      {onCancel && <button type="button" className="composer-amount-cancel" onClick={onCancel}>{tr('Cancel')}</button>}
    </div>}
  </div>;
}

function NetworkBadge({ network }: { network: string }) {
  return <span className="composer-bridge-network-icon" aria-hidden="true"><NetworkBrandIcon network={network}/></span>;
}
function NetworkPicker({ network, options, unavailable = [], onSelect }: { network: string; options: readonly string[]; unavailable?: readonly string[] | undefined; onSelect(network: string): void }) {
  const { t: tr } = useLocale();
  return <fieldset className="composer-stock-options composer-network-options">
    <legend className="sr-only">{tr("Choose network")}</legend>
    {[...options, ...unavailable].map(option => <button key={option} type="button" className="composer-stock-option" disabled={unavailable.includes(option)} aria-label={option} aria-pressed={option === network} data-selected={option === network || undefined} onClick={() => onSelect(option)}>
      <NetworkBadge network={option}/><span>{option}</span>
      <svg className="composer-stock-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
    </button>)}
  </fieldset>;
}

export type AssetNetworkPickerProps = {
  id: string; side: 'source' | 'destination'; symbol: string; network: string; tokens: readonly string[]; networks: readonly string[]; unavailable?: readonly string[] | undefined;
  onTokenChange(symbol: string): void; onNetworkChange(network: string): void; onCollapse(): void;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card's market pick (one registry market id of its protocol). */
  onMarketChange?: ((market: string) => void) | undefined;
  bridge?: boolean; selectedReference?: string | undefined;
  /** BUILD AAVE-V3-CARD-CATALOG-FIX-001: an editable lending card lists its market's live Aave reserve catalog for its action, in the card itself. */
  lending?: LendingPickerData | undefined;
  /** BUILD-BASE-001: an official-catalog network's search (the whole validated catalog behind the shortcuts). */
  search?: { readonly chain: string; readonly accept: (asset: CanonicalAsset) => boolean; readonly identity?: boolean; onSelect(symbol: string): void;
    /** BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P01): on Solana, which verified catalog tokens this operation can use (a swap: no Token-2022 mint). */
    readonly solanaAccept?: ((asset: SolanaCatalogAsset) => boolean) | undefined } | undefined;
};

/**
 * APPV2 (owner decision 1, Option A; the V2 token and network selector): an optional presentation of the token, bridge and Stocks side panels,
 * given by context around the V2 Canvas. It receives the panel's own data and the very choices the panel makes (`AssetPickerView`, built from the
 * panel's props with the same guards), so a shortcut, a search result, a reserve, a market or a network calls exactly what the existing panel calls.
 * Absent (every existing page), each panel renders exactly as before. `exitMs`: how long a closed panel stays, marked `closing`, for its animation.
 */
export type AssetPickerSearch = { readonly source: 'catalog'; readonly chain: string; readonly accept?: ((asset: CanonicalAsset) => boolean) | undefined; readonly assetClass?: AssetClass | undefined }
  | { readonly source: 'solana'; readonly accept?: ((asset: SolanaCatalogAsset) => boolean) | undefined };
export type AssetPickerView = {
  /** Coins named by themselves and not by a network's contract (a watched price: BTC, ETH, SOL), listed above whichever network is browsed. */
  readonly coins?: readonly { readonly symbol: string; readonly name: string; readonly network: string; readonly selected: boolean; choose(): void }[] | undefined;
  /** Automation cards can additionally find exact contracts and mints outside a network's catalog. */
  readonly discovery?: {
    readonly network: import('../domain/automation-token').TokenNetwork;
    accept(token: import('../domain/automation-token').AutomationToken): boolean;
    choose(token: import('../domain/automation-token').AutomationToken): void;
  } | undefined;
  /** A fixed wallet-local list. Never refresh the public portfolio or start a market preview for these rows. */
  readonly localRows?: ReadonlyMap<string, string>;
  readonly id: string; readonly kind: 'token' | 'bridge' | 'stocks'; readonly side?: 'source' | 'destination' | undefined;
  /** The selected token (symbol) and, for a bridge, its exact reference (`address@decimals`), as the existing panel compares them. */
  readonly symbol: string; readonly selectedReference?: string | undefined;
  readonly network: string; readonly networks: readonly string[]; readonly unavailable: readonly string[];
  /** The panel's shortcuts (the action's existing options on this network); a lending card lists its reserve catalog instead. */
  readonly tokens: readonly string[];
  /** The existing search the panel offers: a network's validated catalog, or the verified Solana catalog. */
  readonly search?: AssetPickerSearch | undefined;
  readonly lending?: LendingPickerData | undefined;
  readonly closing: boolean;
  chooseShortcut(symbol: string): void;
  readonly chooseAsset?: ((asset: CanonicalAsset) => void) | undefined;
  /** A verified Solana result (`SOL` or `mint@decimals`), as the existing Solana search reports it. */
  readonly chooseReference?: ((reference: string) => void) | undefined;
  readonly chooseMarket?: ((market: string) => void) | undefined;
  /** Absent: the panel offers no network choice (Stocks are on Robinhood Chain only). */
  readonly chooseNetwork?: ((network: string) => void) | undefined;
  collapse(): void;
};
export const AssetPickerPresentationContext = createContext<{ readonly Picker: ComponentType<AssetPickerView>; readonly exitMs: number } | null>(null);
/**
 * The panel's data and choices for a presentation, with the panel's own guards: a shortcut must be one of the action's options, a network one of
 * those offered and not the current one; a search result is reported as the panel's search reports it (a bridge's by its exact reference).
 */
export function assetPickerView(props: AssetNetworkPickerProps, closing = false): AssetPickerView {
  const { tokens, networks, network, search, onTokenChange, onNetworkChange } = props;
  return { id: props.id, kind: props.bridge ? 'bridge' : 'token', side: props.side, symbol: props.symbol, selectedReference: props.selectedReference,
    network, networks, unavailable: props.unavailable ?? [], tokens, lending: props.lending, closing,
    search: search ? network === 'Solana' ? { source: 'solana', accept: search.solanaAccept } : { source: 'catalog', chain: search.chain, accept: search.accept } : undefined,
    chooseShortcut: token => { if (tokens.includes(token)) onTokenChange(token); },
    chooseAsset: search ? asset => search.onSelect(search.identity ? asset.address ? `${asset.address}@${asset.decimals}` : asset.symbol : asset.symbol) : undefined,
    chooseReference: search ? reference => search.onSelect(reference) : undefined, chooseMarket: props.onMarketChange,
    chooseNetwork: choice => { if (networks.includes(choice) && choice !== network) onNetworkChange(choice); }, collapse: props.onCollapse };
}
function AssetNetworkPicker({ closing = false, ...props }: AssetNetworkPickerProps & { closing?: boolean }) {
  const presentation = useContext(AssetPickerPresentationContext);
  if (!presentation) return <ExistingAssetNetworkPicker {...props}/>;
  return <presentation.Picker {...assetPickerView(props, closing)}/>;
}
/**
 * APPV2: a side panel that closes stays, marked `closing`, for its presentation's closing animation, then goes. Without a presentation
 * (`exitMs` undefined) the panel is returned as given, so it goes at once, as before.
 */
export function useClosingPanel<T>(panel: T, exitMs: number | undefined): T | ReactElement {
  const last = useRef<ReactElement | null>(null);
  const [, setGone] = useState(0);
  const open = isValidElement(panel);
  if (open) last.current = panel;
  useEffect(() => {
    if (open || !exitMs || !last.current) return;
    const timer = setTimeout(() => { last.current = null; setGone(count => count + 1); }, exitMs);
    return () => clearTimeout(timer);
  }, [open, exitMs]);
  return !exitMs || open || !last.current ? panel : cloneElement(last.current as ReactElement<{ closing?: boolean }>, { closing: true });
}

function ExistingAssetNetworkPicker({ id, side, symbol, network, tokens, networks, unavailable, onTokenChange, onNetworkChange, onCollapse, bridge = false, search, selectedReference, lending, onMarketChange }: AssetNetworkPickerProps) {
  const { t: tr } = useLocale();
  const sideLabel = side === 'source' ? 'Source' : 'Destination';
  const shortcuts = <TokenPicker symbol={symbol} network={network} options={tokens} onChange={token => { if (tokens.includes(token)) onTokenChange(token); }}/>;
  const panel = useRef<HTMLElement>(null);
  useRevealPanel(panel);
  return <section ref={panel} id={id} className="composer-stocks-panel composer-bridge-picker nodrag nopan" aria-label={tr(`${sideLabel} ${bridge ? 'bridge' : 'asset'} picker`)}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onKeyDownCapture={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCollapse(); }
    }}>
    <button type="button" className="composer-pool-collapse" aria-label={tr(bridge ? 'Hide bridge picker' : 'Hide token picker')} title={tr(bridge ? 'Hide bridge picker' : 'Hide token picker')} onClick={onCollapse}>
      <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m8 5-5 5 5 5m9-10-5 5 5 5"/></svg>
    </button>
    <div className="composer-bridge-picker-columns">
      <div className="composer-bridge-picker-column" role="region" aria-label={tr(`${sideLabel} token picker`)}>
        <span className="composer-bridge-picker-heading" aria-hidden="true">{tr("Tokens")}</span>
        {!bridge && (lending ? <LendingReservePicker selected={symbol} data={lending} onSelect={token => { if (tokens.includes(token)) onTokenChange(token); }} onSelectMarket={onMarketChange}/> : shortcuts)}
        {search && network !== 'Solana' && <AssetSearch chain={search.chain} selected={selectedReference ?? symbol} accept={search.accept} onSelect={search.onSelect} onSelectAsset={search.identity ? asset => search.onSelect(asset.address ? `${asset.address}@${asset.decimals}` : asset.symbol) : undefined} copy={{
          heading: tr("Search assets"), searchLabel: tr("Search {0} tokens", network), placeholder: tr("Search by symbol or name…"),
          loading: tr("Loading {0} tokens…", network), unavailable: tr("{0} tokens are unavailable right now.", network), retry: tr("Try again"),
          empty: tr("No token matches this search."), results: tr("{0} token results", network), total: count => tr("{0} tokens · type to search", count) }}/>}
        {search && network === 'Solana' && <SolanaVerifiedAssetSearch selected={selectedReference ?? symbol} onSelect={search.onSelect} accept={search.solanaAccept} copy={{
          heading: tr('Search assets'), searchLabel: tr('Search Solana tokens'), placeholder: tr('Search by symbol or mint…'),
          loading: tr('Loading {0} tokens…', network), unavailable: tr('{0} tokens are unavailable right now.', network), retry: tr('Try again'),
          empty: tr('No token matches this search.'), results: tr('{0} token results', network), excluded: count => tr('{0} entries excluded because display metadata is incomplete.', count), total: count => tr('{0} tokens · type to search', count) }}/>}
        {bridge && shortcuts}
      </div>
      <div className="composer-bridge-picker-column" role="region" aria-label={tr(bridge ? `${sideLabel} network picker` : 'Action network picker')}>
        <span className="composer-bridge-picker-heading" title={tr(bridge ? undefined : 'One network for all assets in this action')} aria-hidden="true">{tr("Networks")}</span>
        {!networks.length && !bridge && <p className="muted">{tr("No supported networks in the connected wallet environment.")}</p>}
        <NetworkPicker network={network} options={networks} unavailable={unavailable} onSelect={choice => { if (networks.includes(choice) && choice !== network) onNetworkChange(choice); }}/>
      </div>
    </div>
  </section>;
}

function EquityPill({ equity, onToggle, expanded, controls }: { equity: string; onToggle(): void; expanded: boolean; controls: string }) {
  const { t: tr } = useLocale();
  return <button type="button" className="composer-token-chip composer-equity-pill nodrag nopan" aria-label={tr("Select stock")} aria-expanded={expanded} aria-controls={controls}
    onClick={event => { event.stopPropagation(); onToggle(); }} onKeyDown={event => event.stopPropagation()}>
    <span className="composer-token-avatar composer-robinhood-avatar">
      <img src="/brand/robinhood-avatar.jpg" width="22" height="22" alt={tr("Robinhood")}/>
      <span className="composer-network-badge" data-network="robinhood" role="img" aria-label={tr("Robinhood Chain network")} title={tr("Robinhood Chain")}><NetworkBrandIcon network="Robinhood Chain"/></span>
    </span>
    <span className="composer-amount-token">{tr(equity)}</span>
    <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4 3 3 3-3"/></svg>
  </button>;
}

/** Featured Stock Tokens: shortcuts only, never the limit of the catalog. */
function StockPicker({ equity, options, onChange }: { equity: string; options: readonly string[]; onChange(equity: string): void }) {
  const { t: tr } = useLocale();
  const name = useId();
  return <fieldset className="composer-stock-options">
    <legend className="sr-only">{tr("Choose stock")}</legend>
    {options.map(symbol => <label key={symbol} className="composer-stock-option" data-selected={symbol === equity || undefined}>
      <input className="sr-only" type="radio" name={name} value={symbol} checked={symbol === equity} onChange={() => onChange(symbol)}/>
      <span>{symbol}</span>
      <svg className="composer-stock-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
    </label>)}
  </fieldset>;
}
/**
 * BUILD-RH-002: featured shortcuts plus search over every validated active official Robinhood Stock Token. Loading, empty and
 * unavailable states are explicit; a result configures the same Stocks card. No registry data beyond symbol and name is shown.
 * BUILD-BASE-001: the search is the shared catalog asset search.
 */
export type StocksPanelProps = { id: string; equity: string; onChange(equity: string): void; onCollapse(): void };
/** The Stocks panel's choices for a presentation: a featured shortcut and a search result both set the equity by symbol (Robinhood Chain only). */
export const stocksPickerView = (props: StocksPanelProps, closing = false): AssetPickerView => ({ id: props.id, kind: 'stocks', symbol: props.equity,
  network: ROBINHOOD_NETWORK, networks: [], unavailable: [], tokens: featuredStockSymbols(), closing,
  search: { source: 'catalog', chain: ROBINHOOD_CHAIN, assetClass: 'STOCK_TOKEN' }, chooseShortcut: props.onChange, chooseAsset: asset => props.onChange(asset.symbol), collapse: props.onCollapse });
function StocksPanel({ closing = false, ...props }: StocksPanelProps & { closing?: boolean }) {
  const presentation = useContext(AssetPickerPresentationContext);
  if (!presentation) return <ExistingStocksPanel {...props}/>;
  return <presentation.Picker {...stocksPickerView(props, closing)}/>;
}
function ExistingStocksPanel({ id, equity, onChange, onCollapse }: StocksPanelProps) {
  const { t: tr } = useLocale();
  const panel = useRef<HTMLElement>(null);
  useRevealPanel(panel);
  return <section ref={panel} id={id} className="composer-stocks-panel composer-stocks-catalog nodrag nopan" aria-label={tr("Stocks configuration")} onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()} onKeyDownCapture={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCollapse(); } }}>
    <button type="button" className="composer-pool-collapse" aria-label={tr("Hide Stocks configuration")} title={tr("Hide Stocks configuration")} onClick={onCollapse}>
      <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m8 5-5 5 5 5m9-10-5 5 5 5"/></svg>
    </button>
    <span className="composer-bridge-picker-heading">{tr("Featured")}</span>
    <StockPicker equity={equity} options={featuredStockSymbols()} onChange={onChange}/>
    <AssetSearch chain={ROBINHOOD_CHAIN} selected={equity} assetClass="STOCK_TOKEN" onSelect={onChange} copy={{ heading: tr("Search assets"),
      searchLabel: tr("Search Stock Tokens"), placeholder: tr("Search by symbol or company name…"), loading: tr("Loading Robinhood Stock Tokens…"),
      unavailable: tr("Robinhood Stock Tokens are unavailable right now."), retry: tr("Try again"), empty: tr("No Stock Token matches this search."),
      results: tr("Stock Token results"), total: count => tr("{0} Stock Tokens · type to search", count) }}/>
  </section>;
}

const priceStrategies = [
  { title: 'Estável', label: 'Stable', range: '± 0.03%', description: 'Good for stablecoins or pairs with low volatility' },
  { title: 'Amplo', label: 'Wide', range: '–50% — +100%', description: 'Good for volatile pairs' },
  { title: 'Unilateral inferior', label: 'Lower single-sided', range: '–50%', description: 'Provide liquidity if the price falls' },
  { title: 'Unilateral superior', label: 'Upper single-sided', range: '+100%', description: 'Provide liquidity if the price rises' },
] as const;

/** Selection previews only; the authored protocol stays in the position editor. */
function PoolProviderSelector({ provider, chain }: { provider: string; chain: string }) {
  const { t: tr } = useLocale();
  const active = /solana|orca/i.test(`${provider} ${chain}`) ? 'Solana' : /uniswap/i.test(provider) ? 'Uniswap' : provider || 'Uniswap';
  const [choice, setChoice] = useState(active);
  useEffect(() => { setChoice(active); }, [active]);
  const options = ['Uniswap', 'Solana'].includes(active) ? ['Uniswap', 'Solana'] : [active, 'Uniswap', 'Solana'];
  return <div className="composer-pool-mode composer-pool-provider nodrag nopan" role="group" aria-label={tr("Liquidity provider")}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {options.map(option => <button key={option} type="button" aria-pressed={choice === option} onClick={() => setChoice(option)}>{option}</button>)}
  </div>;
}

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card's protocol (Kamino Lend / Jupiter Lend) and, when its asset has several markets
 * (Jupiter Lend SOL: Earn or a Borrow vault), its market — rendered only on such a card (an Aave card has neither, so its DOM is unchanged).
 * Each choice only edits the card's draft; applying it is the card's ordinary edit, followed by a fresh Simulation and Review.
 */
type LendingChoice = { readonly id: string; readonly label: string };
function LendingProtocolSelector({ protocols, selected, onSelect }: { protocols: readonly LendingChoice[]; selected: string | undefined; onSelect(protocol: string): void }) {
  const { t: tr } = useLocale();
  return <div className="composer-pool-mode composer-lending-protocol nodrag nopan" role="group" aria-label={tr('Lending protocol')}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {protocols.map(option => <button key={option.id} type="button" aria-pressed={option.id === selected} onClick={() => { if (option.id !== selected) onSelect(option.id); }}>{tr(option.label)}</button>)}
  </div>;
}
type LendingMarketChoice = { readonly id: string; readonly product: 'KAMINO_RESERVE' | 'JUPITER_EARN' | 'JUPITER_VAULT'; readonly pair: readonly [string, string] | null };
function LendingMarketSelector({ markets, selected, onSelect }: { markets: readonly LendingMarketChoice[]; selected: string | undefined; onSelect(market: string): void }) {
  const { t: tr } = useLocale();
  return <div className="composer-pool-mode composer-lending-market nodrag nopan" role="group" aria-label={tr('Lending market')}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {/* The short label ("Earn", "SOL/USDC") is named in full for assistive technology and on hover ("Earn (not collateral)", "Borrow vault SOL/USDC"). */}
    {markets.map(option => <button key={option.id} type="button" aria-label={solanaMarketName(option, tr)} title={solanaMarketName(option, tr)} aria-pressed={option.id === selected}
      onClick={() => { if (option.id !== selected) onSelect(option.id); }}>{solanaMarketName(option, tr, true)}</button>)}
  </div>;
}

/**
 * P03: what a card's unapplied edit does by itself. `autoValue`: the amount a typing pause applies, or null while nothing does. `simulateHint`: the edit
 * waits for Simulate, and the card says so. `typedHere`: the owner typed the amount for exactly the networks and assets the card shows.
 */
export function typedAmountPlan(card: Pick<ComposerCardData, 'amountEditor' | 'recipient' | 'destination' | 'funding'>, { typedHere, directCommit }: { readonly typedHere: boolean; readonly directCommit: boolean }) {
  const editor = card.amountEditor;
  if (!editor?.changed || !directCommit) return { autoValue: null, simulateHint: false };
  const picked = Boolean(card.destination?.changed || card.funding?.changed || card.funding?.protocolChanged || editor.autoApply === false);
  const applies = editor.newStep ? Boolean(editor.queued) && (typedHere || !editor.blocked) : typedHere || !picked;
  const addressed = (changed: boolean | undefined, valid: boolean) => !changed && !editor.newStep || valid;
  const ready = applies && (!card.recipient || addressed(card.recipient.changed, card.recipient.status === 'valid'))
    && (!card.destination || addressed(card.destination.changed, destinationFieldState(card.destination.status) === 'normal'));
  const complete = COMPLETE_TYPED_AMOUNT.test(editor.value) && Number(editor.value) > 0;
  return { autoValue: ready && complete ? editor.value : null, simulateHint: !editor.newStep && !applies && complete && editor.simulates !== false };
}

/** Shared editable percentage; acceptance still belongs to the position form. */
export function PoolCustomRange({ card, value, onChange }: { card: string | undefined; value: number; onChange(value: number): void }) {
  const { t: tr } = useLocale();
  // P03: the text stays as it is being typed ("", "0.0", "12.50"); the range follows every usable number in it, and leaving the field shows the range in use.
  const [typed, setTyped] = useState<{ readonly text: string; readonly value: number } | null>(null);
  const text = typed && typed.value === value ? typed.text : String(value);
  function type(next: string) {
    const percent = Number(next), usable = usablePercent(percent);
    if (!percent) { setTyped({ text: next, value }); return; }
    setTyped(usable === percent ? { text: next, value: usable } : null);
    onChange(percent);
  }
  return <div className="composer-pool-custom nodrag nopan" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {/* A cleared or zero percentage is no range: Simulate waits for it instead of using the one before it. Leaving the field shows that one again. */}
    <LiveField card={card} draft={typed && !Number(typed.text) ? typed.text : null} valid={false} commit={() => false}/>
    <label className="composer-pool-custom-box"><span>{tr("Custom")}</span>
      <span className="composer-pool-custom-value"><span>±</span><input type="number" aria-label={tr("Custom range percentage")} inputMode="decimal" min="0.01" max="90" step="0.01" value={text} style={{ width: `${Math.max(text.length, 1)}ch` }} onChange={event => type(event.target.value)} onBlur={() => setTyped(null)}/><span>%</span></span>
    </label>
  </div>;
}

/** Product presentation only; authored ranges still use the existing position editor. */
function PoolRangeSelector({ mode, priced, onChange }: { mode: 'Tick' | 'Price'; /** P03: false where no reference price exists to show a range around. */ priced: boolean; onChange(mode: 'Tick' | 'Price'): void }) {
  const { t: tr } = useLocale();
  return <div className="composer-pool-range nodrag nopan" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <div className="composer-pool-mode" role="group" aria-label={tr("Liquidity range view")}>
        {(['Tick', 'Price'] as const).map(option => <button key={option} type="button" aria-pressed={mode === option} disabled={option === 'Price' && !priced}
          title={option === 'Price' && !priced ? tr('There is no live price for this pool here. Set its range in the card settings.') : undefined} onClick={() => {
          onChange(option);
        }}>{tr(option)}</button>)}
      </div>
  </div>;
}

function PoolPricePanel({ strategy, onSelect, onCollapse }: { strategy: PoolPricePreset | null; onSelect(strategy: PoolPricePreset): void; onCollapse(): void }) {
  const { t: tr } = useLocale();
  const id = useId();
  const panel = useRef<HTMLFieldSetElement>(null);
  useRevealPanel(panel);
  return <fieldset ref={panel} className="composer-pool-presets nodrag nopan" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <legend className="sr-only">{tr("Price strategies")}</legend>
      <button type="button" className="composer-pool-collapse" aria-label={tr("Hide price strategies")} title={tr("Hide price strategies")} onClick={onCollapse}>
        <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m8 5-5 5 5 5m9-10-5 5 5 5"/></svg>
      </button>
      {priceStrategies.map(preset => <label key={preset.title} className="composer-pool-preset" data-selected={strategy === preset.title || undefined}>
        <input className="sr-only" type="radio" name={`${id}-strategy`} value={preset.title} checked={strategy === preset.title} onChange={() => onSelect(preset.title)}/>
        <span className="composer-pool-preset-heading">
          <span className="composer-pool-preset-title">{tr(preset.label)}</span>
          <span className="composer-pool-preset-check" aria-hidden="true"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8 3 3 7-7"/></svg></span>
        </span>
        <span className="composer-pool-preset-range">{tr(preset.range)}</span>
        <span className="composer-pool-preset-description">{tr(preset.description)}</span>
      </label>)}
    </fieldset>;
}

/**
 * BUILD-FLOFI-UX-FIX-003: the number's length, so CSS sizes it to fit its column on one line (`globals.css`, `--amount-chars`). Presentation only:
 * the value itself is never rounded or shortened here; a value too long even at the smallest size is clipped with its full text on hover.
 */
const amountFit = (value: string): CSSProperties => ({ ['--amount-chars' as string]: String(Math.max(value.length, 5)) });
/** A configured slippage limit as a plain percentage (`1% (100 bps)` → `1%`): basis points are an internal unit (board 16 §9). */
export const priceDifference = (formatted: string) => formatted.replace(/\s*\(\d+ bps\)$/, '');
/**
 * P0 approved UX (board 04), BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: a quoted amount is shown with at most six significant
 * digits (`0.000486123456` → `0.000486123`; from seven integer digits a compact unit, `1234567.89` → `1.23457M`, PT `1,23457 mi`), rounded half
 * up with exact decimal arithmetic (no floating point), in the interface language. Display only: the full value stays
 * in the title and the disclosure, and nothing here is ever sent to a quote, a simulation or a transaction. Anything that is not a plain decimal
 * is returned unchanged.
 */
export function significantAmount(value: string, digits = 6, language: 'EN' | 'PT' = 'EN'): string {
  // BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: the global rule (an estimate, rounded to nearest) for the default six digits.
  // A large amount reads compactly (1.23457M) rather than with invented digits. BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R06): an exact value is shown
  // normalized too (no trailing zeros, the interface's decimal separator: 0.040000000000000000 → 0.04, PT 0,04), so every read-only surface reads the same;
  // the value as written stays one tap away (CardAmount discloses it whenever the shown text differs).
  if (digits === 6 && /^\d+(?:\.\d+)?$/.test(value)) return displayTokenAmount(value, { marker: false, group: false, language })?.value ?? value;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || digits < 1) return value;
  const integer = match[1]!.replace(/^0+(?=\d)/, ''), fraction = match[2] ?? '';
  const keep = integer === '0' ? /^0*/.exec(fraction)![0].length + digits : Math.max(0, digits - integer.length);
  if (fraction.length <= keep) return value;
  const kept = integer + fraction.slice(0, keep);
  const rounded = fraction.charCodeAt(keep) - 48 >= 5 ? (BigInt(kept) + 1n).toString().padStart(kept.length, '0') : kept;
  const whole = rounded.slice(0, rounded.length - keep) || '0', decimals = rounded.slice(rounded.length - keep).replace(/0+$/, '');
  return decimals ? `${whole}.${decimals}` : whole;
}
/**
 * BUILD-FLOFI-UX-FIX-003: one card value. A quote on its way is a quiet, fixed-size placeholder (never "Calculating…" text that wraps and resizes
 * the card); one persistent polite live region per primary value, so assistive technology hears "Calculating estimate…" and then the amount. A
 * value too long for its column even at the smallest size is clipped with an ellipsis; hover (title) does not exist on touch screens, so a clipped
 * value becomes a disclosure: a tap, click, Enter or Space shows the exact value and its token over the card; a second tap, Escape, a tap
 * elsewhere, focus leaving it, or a new value hides it. Values that fit stay plain text (with the title). Clipping is measured before paint, so the
 * interactive state and the inserted value reach assistive technology together. Presentation only: the value is never shortened; with `round` (a
 * quoted output, board 04) it is shown with six significant digits and the exact value opens the same way.
 */
function CardAmount({ value, fallback, token, loading, live = true, className = 'composer-amount-value', fit = true, round = false }: { value: string | undefined; fallback: string; token: string; loading: boolean; live?: boolean; className?: string; fit?: boolean;
  /** P0 approved UX (board 04): show at most six significant digits; the exact value stays in the title and the disclosure. */ round?: boolean }) {
  const { t: tr, language } = useLocale();
  const display = round && value ? significantAmount(value, 6, language === 'PT' ? 'PT' : 'EN') : value;
  const shownRef = useRef<HTMLSpanElement>(null), exactRef = useRef<HTMLSpanElement>(null), exactId = useId();
  const [clipped, setClipped] = useState(false), [openFor, setOpenFor] = useState<string | null>(null);
  const pending = loading && !value;
  useLayoutEffect(() => {
    const element = shownRef.current;
    // No value (a quote on its way): nothing to disclose, and the bubble stays closed when the next quote arrives, even with the same value.
    if (!element || !value) { setClipped(false); setOpenFor(null); return; }
    const measure = () => setClipped(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [value, pending]);
  const expandable = !!value && (clipped || display !== value);
  // Open for one exact value only: a new quote or a value that now fits closes it, and it never reopens by itself.
  const open = expandable && openFor === value;
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || shownRef.current?.contains(target) || exactRef.current?.contains(target)) return;
      setOpenFor(null);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const toggle = () => setOpenFor(current => current === value ? null : value ?? null);
  const close = (refocus: boolean) => { setOpenFor(null); if (refocus) shownRef.current?.focus(); };
  // Focus moving anywhere but the value or its bubble closes it (Tab never leaves it covering the next control).
  const leave = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (next instanceof Node && (shownRef.current?.contains(next) || exactRef.current?.contains(next))) return;
    setOpenFor(null);
  };
  // Keys stay with the value (as with the token pills): Escape closes here and never reaches the canvas or a page-level handler.
  const keys = (event: KeyboardEvent, own: boolean) => {
    event.stopPropagation();
    if (event.key === 'Escape' && open) { event.preventDefault(); close(true); }
    else if (own && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(); }
  };
  const shown = pending
    ? <span className={`${className} composer-amount-loading`}><span className="composer-amount-skeleton" aria-hidden="true"/><span className="sr-only">{tr('Calculating estimate…')}</span></span>
    : <span ref={shownRef} className={`${className}${expandable ? ' nodrag nopan' : ''}`} style={fit ? amountFit(display ?? fallback) : undefined}
      title={value ?? undefined} data-clipped={expandable || undefined} data-rounded={display !== value || undefined} role={expandable ? 'button' : undefined}
      tabIndex={expandable ? 0 : undefined} aria-expanded={expandable ? open : undefined} aria-controls={open ? exactId : undefined}
      onClick={expandable ? event => { event.stopPropagation(); toggle(); } : undefined}
      onKeyDown={expandable ? event => keys(event, true) : undefined} onBlur={open ? leave : undefined}>
      {tr(display ?? fallback)}
    </span>;
  return <>
    {live ? <span className="composer-amount-live" aria-live="polite" aria-busy={pending ? true : undefined}>{shown}</span> : shown}
    {open && <span ref={exactRef} id={exactId} className="composer-amount-exact nodrag nopan" role="note" aria-label={tr('Exact amount')} tabIndex={-1}
      onClick={event => event.stopPropagation()} onKeyDown={event => keys(event, false)} onBlur={leave}>
      {value} <span className="composer-amount-exact-token">{token}</span>
    </span>}
  </>;
}
/** Display priority is shared by all value boxes in the card; token inputs keep their denomination. */
function ValueBox({ amount, token, tokenAddress, network, source, label, hint, editor, inputLabel, equity, picker, fiatFirst, onFiatFirstChange, readOnly = false, invalid = false, usd, loading = false, caption, round = false, placeholder, assist }: {
  /** APPV2: the amount's balance and shortcuts (`CardAmountAssistContext`), drawn last in the box; absent, the box is unchanged. */ assist?: ReactNode;
  tokenAddress?: string | undefined; usd?: UsdLine; invalid?: boolean; readOnly?: boolean; loading?: boolean; amount?: string | undefined; token: string; network: string; source?: boolean; label?: string; hint: string; editor?: (Pick<CanvasAmountEditor, 'value' | 'formId' | 'onChange'> & { onEscape?: () => void }) | undefined; inputLabel?: string; equity?: { symbol: string; onToggle(): void; expanded: boolean; controls: string }; picker?: TokenPickerControl; fiatFirst: boolean; onFiatFirstChange: (fiatFirst: boolean) => void;
  /** P0 approved UX (board 04): the box's visible role ("You send", "You receive, approximately"); its accessible group name is unchanged. */ caption?: string | undefined;
  /** Six significant digits for a quoted output (display only). */ round?: boolean;
  /** Board 05: what stands in for a value that cannot exist yet ("calculated after the network"). */ placeholder?: string | undefined }) {
  const { t: tr } = useLocale();
  // BUILD-FLOFI-UX-FIX-003: the box keeps one line; a clipped value's exact text opens on tap, click or keyboard (CardAmount).
  const shown = (value: string | undefined, fallback: string) => placeholder && !value ? <span className="composer-amount-placeholder">{tr(placeholder)}</span>
    : <CardAmount value={value} fallback={fallback} token={token} loading={loading} round={round}/>;
  const captionLine = caption ? <span className="composer-value-caption">{tr(caption)}</span> : null;
  if (readOnly) return <span className={`numeric composer-amount-box ${source ? 'composer-amount' : 'composer-destination-box'}`}
    role="group" aria-label={tr(label ?? (source ? 'Source amount' : 'Destination amount'))} data-symbolic={!amount || undefined} title={tr(hint)}>
    <span className="composer-value-column">{shown(amount, '—')}</span>{tr(' ')}
    <TokenChip symbol={token} network={network.replace(/ \(\d+\)$/, '').replace('Robinhood Chain Testnet', 'Robinhood Chain')}/>
  </span>;
  // BUILD-FIX-UX-001: USD first is offered only when a verified USD estimate exists; otherwise the line says why there is none.
  const usdFirst = fiatFirst && usd?.kind === 'value';
  const tokenValue = editor ? <TokenAmountInput className={`composer-token-value ${usdFirst ? 'composer-fiat-value' : 'composer-amount-value'}`}
    aria-label={tr(inputLabel ?? `Source amount (${token})`)} inputMode="decimal" autoComplete="off" spellCheck={false} maxLength={80}
    form={editor.formId} value={editor.value} style={usdFirst ? { width: `${Math.max(editor.value.length, 1)}ch` } : amountFit(editor.value)}
    aria-invalid={invalid || undefined} onValueChange={editor.onChange}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' && editor.onEscape) { event.preventDefault(); editor.onEscape(); } }}/>
    : usdFirst ? <span className="composer-fiat-value">{tr(amount ?? '0')}</span> : shown(amount, '0');
  return <span className={`numeric composer-amount-box nodrag nopan ${source ? 'composer-amount' : 'composer-destination-box'}`}
    role="group" aria-label={tr(label ?? (source ? 'Source amount' : 'Destination amount (unquoted placeholder)'))}
    data-symbolic={!amount || undefined} title={tr(hint)}>
    <span className="composer-value-column">
      {captionLine}
      <span className="composer-value-line">
        {usdFirst ? <button type="button" className="composer-primary-fiat" style={amountFit(usd.text)} aria-label={tr("Show token amount first")} title={tr(usd.title)} onClick={() => onFiatFirstChange(false)}>{tr(usd.text)}</button> : tokenValue}
      </span>
      {usdFirst ? <span className="composer-token-subline">{editor ? <>{tr(tokenValue)}<span>{tr(token)}</span></>
        // BUILD-FLOFI-UX-FIX-003: a token amount too long for the sub-line is clipped with an ellipsis and opens like the primary value.
        : <><CardAmount value={amount} fallback="0" token={token} loading={false} live={false} className="composer-subline-amount" fit={false} round={round}/>{' '}<span className="composer-subline-token">{tr(token)}</span></>}</span>
        : usd?.kind === 'value' ? <button type="button" className="composer-fiat-value" data-usd="value" aria-label={tr("Show USD value first")} title={tr(usd.title)} onClick={() => onFiatFirstChange(true)}>{tr(usd.text)}</button>
        // BUILD-FLOFI-UX-FIX-003: no USD figure, no words: the line keeps its height (no layout shift) and says nothing that adds no value.
        : usd?.kind === 'test-token' ? <span className="composer-fiat-value" data-usd="test-token" title={tr(usd.title)}>{tr(usd.text)}</span>
        : <span className="composer-fiat-value" data-usd={usd?.kind ?? 'unavailable'} aria-hidden="true"/>}
    </span>
    {equity ? <EquityPill equity={equity.symbol} onToggle={equity.onToggle} expanded={equity.expanded} controls={equity.controls}/> : picker ? <TokenPill symbol={token} network={network} picker={picker} address={tokenAddress}/> : <TokenChip symbol={token} network={network} address={tokenAddress}/>}
    {assist}
  </span>;
}

/**
 * APPV2 (owner decision 1, Option A; the V2 amount refinement): an optional presentation of a card's source amount helpers — the wallet's balance of
 * the token being spent and 25% · 50% · 75% · Max — given by context around the V2 Canvas. The card passes only what it already knows (the
 * amount's network and token, its kind of action, its signing wallets, whether an earlier step funds it) and its existing amount change; the
 * presentation decides what can be shown from data that already exists. Absent (every existing page), nothing is drawn.
 */
export type CardAmountAssistProps = { readonly network: string; readonly token: string; readonly tokenAddress?: string | undefined;
  readonly action: 'SWAP' | 'BRIDGE' | 'TRANSFER' | 'SUPPLY'; readonly owner: string | null | undefined; readonly evmOwner: string | null | undefined;
  readonly solanaOwner: string | null | undefined; readonly nodeId?: string | undefined;
  /** An earlier step funds this card (its amount is a cap on what that step delivers): never a wallet balance or a share of it. */
  readonly dependent: boolean;
  /** The card's own amount change (the same as typing it): it only configures the amount. */
  onPick(amount: string): void };
export const CardAmountAssistContext = createContext<ComponentType<CardAmountAssistProps> | null>(null);
/** The actions whose source amount is spent from the wallet's own balance (the amount shortcuts' existing scope); other cards get no helpers. */
const ASSIST_ACTIONS: Readonly<Record<string, CardAmountAssistProps['action']>> = { Swap: 'SWAP', Stocks: 'SWAP', Bridge: 'BRIDGE', Send: 'TRANSFER', Supply: 'SUPPLY' };

export type ComposerCardData = {
  onInvertBridge?: () => void;
  connectable?: boolean;
  actionSelection?: { selection: CryptoSelection; networks: readonly string[]; valid: boolean; tokens: { source: readonly string[]; destination: readonly string[] }; onNetwork(network: string): void; onToken(side: 'source' | 'destination', token: string): void;
    /** BUILD-SOLANA-MAINNET-001: exchanges From and To (Swap cards only; absent where the reversed pair is unavailable or the step is not editable). */
    onInvert?: () => void;
    /** BUILD AAVE-V3-CARD-CATALOG-FIX-001: a lending card's registry reserve (its exact address) and, when editable, its live catalog picker. */
    assetAddress?: string; lending?: LendingPickerData;
    /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (Solana lending cards only): the network's protocols (the selector shows when there are several), the
     * markets of the selected asset (shown when there are several) and the exact-market pick of the card's own market picker. */
    protocols?: readonly LendingChoice[]; onProtocol?: (protocol: string) => void;
    markets?: readonly LendingMarketChoice[]; onMarket?: (market: string) => void };
  /** BUILD AAVE-V3-CARD-CATALOG-FIX-001: the earlier step whose delivered output this step spends (a sequence such as Swap → Supply). */
  funding?: { readonly step: number; readonly symbol: string; readonly network: string; readonly changed: boolean;
    /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the draft moves the step to another Solana lending protocol or market that spends the same asset. */
    readonly protocolChanged?: string };
  /** BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): what this step takes from the step it is connected to (catalog message, `{0}` = that step). */
  provenance?: { readonly step: number; readonly state: 'inherited' | 'mismatch'; readonly message: string };
  composer: true; step: number; selected: boolean; vertical: boolean;
  summary: ReturnType<typeof composerSummary>;
  estimateWorkflow?: SemanticWorkflow; estimateNodeId?: string; estimateOwner?: string | null;
  amountAssets?: readonly Parameters<typeof displayPriceAsset>[0][];
  estimateEvmOwner?: string | null; estimateSolanaOwner?: string | null;
  amountEditor?: CanvasAmountEditor;
  contextualProposal?: boolean;
  tokenSelection?: { references?: { source: string | undefined; destination: string | undefined }; source: readonly string[]; destination: readonly string[]; onSelect(side: 'source' | 'destination', symbol: string): void };
  networkSelection?: { source: readonly string[]; destination: readonly string[]; valid: boolean; unavailable?: readonly string[]; onSelect(side: 'source' | 'destination', network: string): void };
  /** The Stock Token side of a Robinhood Chain swap against USDG. */
  stocks?: { equity: string; side: 'source' | 'destination'; onEquityChange?(equity: string): void };
  supplyProposal?: { formId: string; reviewLabel?: string; canReview: boolean; hasProposal: boolean; canApply: boolean; onApply(): void };
  recipient?: CardRecipient;
  /** V2-UX-TRANSFERS-002: a Send card's optional private message (never the workflow's). */
  message?: CardMessage;
  /** BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment card's network, asset, recipients and exact total (its own fields). */
  batchPayment?: BatchPaymentCardData;
  /** BUILD-FLOFI-MAINNET-EXEC-002: a Bridge card's destination wallet (auto-filled, editable). */
  destination?: CardDestination;
  poolProposal?: { nodeId: string; formId: string; canReview: boolean; canApply: boolean; onApply(): void };
  onOpenSettings?: () => void;
  /** BUILD-FLOFI-CONVERSATIONAL-001: this card's settings popover is open. */
  settingsOpen?: boolean;
  /** BUILD-FLOFI-BUILDER-UX-002: key facts the step itself holds (`canvasCardParams`), shown as the card's summary rows. Drafts have none. */
  params?: readonly CanvasCardParam[];
  /** BUILD-FLOFI-BUILDER-UX-002 (owner-approved brief): the card's discreet status (`canvasCardStatus`: draft, configured or needs attention), from the
   * workflow's review and the Canvas drafts only. "Configured" is not simulated, approved or executable. Inspection cards have none. */
  cardStatus?: CardStatus;
  /**
   * P0 approved UX (board 05): the step has no network yet (FloFi is asking for it in the chat). Also inferred when the step's summary names no
   * network. The card then shows as a draft: amber border, a dashed "Network?" chip, no received amount, and where to choose the network.
   */
  networkPending?: boolean;
  /**
   * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: this step's execution state, from the authoritative record of the run on this exact workflow
   * (`domain/canvas-execution.ts`). Presentation only: a border, a tint and a compact badge; the card's content, size and position are unchanged.
   */
  execution?: CanvasNodeExecution;
  /** The view shows a running workflow (Execute): every card keeps its estimate and asks for no new quote while it runs. */
  quoteFrozen?: boolean;
} & ({ inspection: true } | { inspection?: false; validation: ReturnType<typeof composerNodeState> });

/** Shared UX-002 card; inspection has no authoring or simulation-result status. */
/**
 * APPV2 (owner decision 1, Option A): an optional place for the Canvas's selection tools (Duplicate, Delete — the Canvas's own buttons and
 * handlers) inside the header of the selected card, given by context around the graph. Absent (every existing page), the header renders
 * exactly as before and those tools stay in the toolbar above the selection.
 */
export const CardHeadToolsContext = createContext<{ readonly tools: ReactNode } | null>(null);
const PrivateTransfer = process.env.FLOFI_CLOAK_REVISION
  ? lazy(() => import('./cloak-chat-card').then(module => ({ default: module.PrivateTransferDialog }))) : null;

export function ComposerCard({ data: card }: { data: ComposerCardData }) {
  const headTools = useContext(CardHeadToolsContext);
  const [privateTransferHost, setPrivateTransferHost] = useState<HTMLElement | null>(null);
  const selection = card.actionSelection?.selection;
  const pickerPresentation = useContext(AssetPickerPresentationContext);
  const AmountAssist = useContext(CardAmountAssistContext);
  const { t: tr, language } = useLocale();
  // UX-007: the shared live quote for swap cards (Swap and the Stocks swap): calculating at once, then this exact amount's estimate or none.
  const quoteNode = card.estimateWorkflow?.nodes.find(n => n.nodeId === card.estimateNodeId);
  const ecosystem = operationWalletEcosystem(quoteNode?.chainId);
  const quoteOwner = ecosystem ? operationWalletAddress(ecosystem,
    (ecosystem === 'solana' ? card.estimateSolanaOwner : card.estimateEvmOwner) ?? card.estimateOwner) : null;
  const quoteDestination = ecosystem === 'solana' ? operationWalletAddress('evm', card.estimateEvmOwner) : operationWalletAddress('solana', card.estimateSolanaOwner);
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: once this step executes, its estimate is kept as shown and never asked again.
  const quoteFrozen = Boolean(card.quoteFrozen || card.execution && card.execution.visual !== 'waiting');
  const quote = useLiveQuote(['Swap', 'Stocks', 'Bridge'].includes(card.summary.action) ? card.estimateWorkflow : undefined,
    card.estimateNodeId ?? '', quoteOwner, card.summary.action === 'Bridge' ? quoteDestination : undefined, quoteFrozen);
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P07): a step that completed has a result, never an estimate: the amount its record proved, or none.
  const completed = card.execution?.visual === 'done';
  const estimate = quote.status === 'ready' && !completed ? quote.estimate : null;
  // P0 workflow execution: an expired quote stays on the card, marked as expired, until its fresh answer replaces it (never a silent '—').
  const expiredEstimate = quote.status === 'expired' && !completed && (!card.inspection || quoteFrozen) ? quote.estimate : null;
  // Execution UX regression fixes: once the step is reconciled, the amount its record observed replaces the estimate from before execution.
  // Only for the card's own output token (a recorded unit of another asset never replaces it); "Delivered" for a delivery to the reviewed recipient.
  const reconciled = card.execution?.visual === 'done' ? card.execution.received ?? null : null;
  const receivedFor = (token: string | null | undefined) => reconciled && (!reconciled.unit || reconciled.unit.toLowerCase() === token?.toLowerCase()) ? reconciled : null;
  const usdState ={ status: quote.status === 'calculating' ? 'pending' as const : estimate ? 'ready' as const : 'none' as const,
    mocked: estimate?.usd?.evidence === 'MOCKED', ...(estimate?.usd ? { observedAt: estimate.usd.observedAt } : {}) };
  const amountAssets = card.inspection || quoteFrozen ? [] : card.amountAssets ?? [];
  const displayPrices = useDisplayPrices(amountAssets.some(asset => displayPriceAsset(asset) !== null));
  function amountUsd(network: string, symbol: string, amount: string | undefined) {
    for (const asset of amountAssets) {
      const feed = displayPriceAsset(asset);
      const observed = feed && displayPrices[feed];
      const assetSymbol = feed === 'ETH' && 'address' in asset ? 'WETH' : feed;
      if (!observed || observed.validUntil <= Date.now() || (symbol !== assetSymbol && !(feed === 'SOL' && symbol === 'WSOL')) || !amount) continue;
      try {
        const value = usdAmount(parseTokenAmount(amount, asset.decimals), asset.decimals, observed.priceUsd);
        return usdLine(network, value, { status: 'ready', mocked: observed.evidence === 'MOCKED', observedAt: observed.observedAt }, language);
      } catch { break; }
    }
    return usdLine(network, null, { status: 'none' }, language);
  }
  const [amountError, setAmountError] = useState<string | null>(null);
  const [fiatFirst, setFiatFirst] = useState(false);
  const stocksCard = card.summary.action === 'Stocks';
  const amountBox = !card.inspection && (card.summary.action === 'Swap' || card.summary.action === 'Bridge' || stocksCard);
  const bridgeCard = !card.inspection && card.summary.action === 'Bridge';
  const poolCard = !card.inspection && card.summary.action === 'Pool / Liquidity';
  const [chosenPoolMode, setPoolMode] = useState<'Tick' | 'Price'>('Tick');
  const [poolPanelOpen, setPoolPanelOpen] = useState(false);
  const [stocksPanelOpen, setStocksPanelOpen] = useState(false);
  const stocksPanelId = useId();
  const [tokenPanel, setTokenPanel] = useState<'source' | 'destination' | null>(null);
  const stockEquity = card.stocks?.onEquityChange ? { symbol: card.stocks.equity, expanded: stocksPanelOpen, controls: stocksPanelId,
    onToggle: () => { setStocksPanelOpen(open => !open); setTokenPanel(null); } } : null;
  const tokenPanelId = useId();
  const tokenTrigger = useRef<HTMLButtonElement | null>(null);
  const [bridgePanel, setBridgePanel] = useState<'source' | 'destination' | null>(null);
  const bridgePanelId = useId();
  const bridgeTrigger = useRef<HTMLButtonElement | null>(null);
  const poolRange = usePoolPriceRange(card.poolProposal?.nodeId);
  // A network without a reference price picked while the Price view is open closes it: the card never shows a range the step does not have.
  const poolMode = poolRange.priced ? chosenPoolMode : 'Tick', unpriced = chosenPoolMode === 'Price' && Boolean(card.poolProposal) && !poolRange.priced;
  useEffect(() => { if (unpriced) changePoolMode('Tick'); }, [unpriced]);
  const poolContributions = usePoolContributionInputs(card.poolProposal?.nodeId);
  function changePoolMode(mode: 'Tick' | 'Price') {
    setTokenPanel(null);
    setPoolMode(mode); setPoolPanelOpen(mode === 'Price');
    if (mode === 'Price') {
      // Review validates the same visible Custom or preset range.
      if (poolMode !== 'Price') poolRange.show();
      void poolRange.refresh();
    }
    else if (poolRange.edited) poolRange.reset();
  }
  const poolNodeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!tokenPanel && !bridgePanel) return;
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !poolNodeRef.current?.contains(event.target)) { setTokenPanel(null); setBridgePanel(null); } };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [tokenPanel, bridgePanel]);
  const poolValues = poolCard ? poolContributions.values ?? card.summary.liquidityValues : undefined;
  const quietAmount = amountBox || (!card.inspection && ['Supply', 'Borrow', 'Repay', 'Withdraw', 'Send'].includes(card.summary.action) && (Boolean(card.amountEditor?.changed) || card.validation.status === 'Draft'));
  const amountParts = card.summary.amount.match(/^(\d+(?:\.\d+)?) (\S+)$/);
  const pair = card.summary.detail ?? card.summary.bridgePair;
  const [pairSource, pairDestination] = pair?.split(' → ') ?? [];
  const received = receivedFor(pairDestination);
  const onInvert = bridgeCard ? card.onInvertBridge : (card.summary.action === 'Swap' || stocksCard) ? card.actionSelection?.onInvert : undefined;
  function invertPair() {
    setAmountError(null);
    setStocksPanelOpen(false);
    onInvert?.();
  }
  const [sourceNetwork = 'Network not specified', destinationNetwork = sourceNetwork] = card.summary.chain.split(' → ');
  // P03: the owner typed this amount for exactly the networks and assets the card shows. An exchanged direction or another pick asks for it again.
  const shownAs = JSON.stringify([card.summary.chain, pair, card.actionSelection?.selection]), [typedFor, setTypedFor] = useState<string | null>(null);
  const editor = card.amountEditor ? { ...card.amountEditor, onChange: (value: string) => { setAmountError(null); setTypedFor(shownAs); card.amountEditor!.onChange(value); } } : undefined;
  // BUILD-FIX-UX-001: an ordinary amount edit applies directly to the editable workflow. A chat (Copilot) proposal keeps its own review.
  // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: an amount bound to the card's external review form (a Send, an Aave reserve picked on the card, or
  // a proposal already waiting) is reviewed by the card's own Review button: Enter submits that form.
  const reviewedByForm = Boolean(editor?.formId && card.supplyProposal);
  const directCommit = Boolean(editor?.onCommit && !reviewedByForm && !card.contextualProposal);
  // P0 workflow execution: a Send's typed recipient is part of the same direct edit as its amount.
  const drafted = Boolean(editor?.changed || card.recipient?.changed || card.destination?.changed);
  function commitAmount(pause = false) {
    if (!editor || !drafted) return;
    if (!directCommit) { setAmountError(editor.onReview()); return; }
    setAmountError(editor.blocked ?? editor.onCommit!(pause));
  }
  // Leaving this step (pointer or touch: a decimal keypad may have no Enter key) applies a valid draft too; focus within the step,
  // its pickers or its Canvas node (selecting the card) does not.
  function commitOnLeave(event: FocusEvent<HTMLElement>) {
    const next = event.relatedTarget, node = event.currentTarget.closest('.react-flow__node');
    if (directCommit && drafted && !(next instanceof Node && (poolNodeRef.current?.contains(next) || node?.contains(next)))) commitAmount();
  }
  // P0 workflow execution: a valid amount the owner stopped typing applies by itself after a short pause (no Enter needed). The field keeps the
  // owner's text, caret and focus (`TokenAmountInput` keeps "1.50" while the step holds 1.5); an unfinished number ("0.", "1.") never applies.
  // BUILD-FLOFI-PRODUCT-FIX-006 (P03): that is every card, once the owner types its number: a Send, an exchanged swap, another stock, a changed
  // destination or funding included, as soon as its address is valid. A change without a typed number (the arrow, a connection's proposal, a
  // destination or another funding alone) never applies on a timer: Simulate, available at once, applies it, and the card says so.
  const queued = Boolean(editor?.queued), { autoValue, simulateHint } = typedAmountPlan(card, { typedHere: typedFor === shownAs, directCommit });
  const commitRef = useRef(commitAmount); commitRef.current = commitAmount;
  useEffect(() => {
    if (autoValue === null) return;
    // A drafted card's settings close with it, once it becomes a step: while its amount is typed there, it waits for the typing to end there.
    const apply = () => { if (queued && document.activeElement?.closest('[role="dialog"]')) timer = setTimeout(apply, AUTO_APPLY_PAUSE_MS); else commitRef.current(true); };
    let timer = setTimeout(apply, AUTO_APPLY_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [autoValue, queued]);
  // Titles name networks without chain numbers (board 16 §9).
  const plainNetwork = (network: string) => network.replace(/ \(\d+\)$/, '');
  function picker(side: 'source' | 'destination'): TokenPickerControl {
    if (bridgeCard) return { label: `Configure ${side} asset`, title: `${side === 'source' ? amountParts?.[2] ?? pairSource : pairDestination} on ${plainNetwork(side === 'source' ? sourceNetwork : destinationNetwork)}`, expanded: bridgePanel === side, controls: bridgePanelId, onToggle: trigger => {
      bridgeTrigger.current = trigger; setBridgePanel(current => current === side ? null : side); setTokenPanel(null);
    } };
    return { label: `Select ${side} token`, title: `${side === 'source' ? poolValues?.[0]?.token ?? amountParts?.[2] ?? pairSource : poolValues?.[1]?.token ?? pairDestination} on ${plainNetwork(sourceNetwork)}`, expanded: tokenPanel === side, controls: tokenPanelId, onToggle: trigger => {
      tokenTrigger.current = trigger; setTokenPanel(current => current === side ? null : side); setPoolPanelOpen(false);
      setBridgePanel(null);
    } };
  }
  function collapseTokens() { setTokenPanel(null); tokenTrigger.current?.focus(); }
  function collapseBridge() { setBridgePanel(null); bridgeTrigger.current?.focus(); }
  const bridgeSymbol = bridgePanel === 'destination' ? pairDestination : amountParts?.[2] ?? pairSource;
  const bridgeNetwork = bridgePanel === 'destination' ? destinationNetwork : sourceNetwork;
  const tokenSymbol = tokenPanel === 'destination' ? poolValues?.[1]?.token ?? pairDestination : poolValues?.[0]?.token ?? amountParts?.[2] ?? pairSource;
  const tokenNetwork = poolCard || tokenPanel === 'source' ? sourceNetwork : destinationNetwork;
  // Authored actions keep their configured assets; draft Swap exposes its existing supported directions.
  const tokenOptions = tokenPanel && tokenSymbol ? card.actionSelection?.tokens[tokenPanel] ?? card.tokenSelection?.[tokenPanel] ?? [tokenSymbol] : [];
  const AmountContainer = editor ? 'form' : 'div';
  // APPV2: the editable source amount's balance and shortcuts, for the actions that spend the wallet's own balance (none on other pages).
  const assistAction = AmountAssist && !card.inspection ? ASSIST_ACTIONS[card.summary.action] ?? null : null;
  const assistFor = (network: string, token: string | undefined, tokenAddress?: string) => AmountAssist && assistAction && editor && token && token !== '—'
    ? <AmountAssist network={network} token={token} tokenAddress={tokenAddress} action={assistAction} owner={card.estimateOwner} evmOwner={card.estimateEvmOwner}
      solanaOwner={card.estimateSolanaOwner} nodeId={card.estimateNodeId} dependent={Boolean(card.provenance || card.funding)} onPick={amount => { takenFromBalance(amount); editor.onChange(amount); }}/> : undefined;
  // P0 approved UX (board 04): no separate flow line (`USDC → ETH`): the card's own value boxes already name what goes in and what comes out.
  // BUILD-FLOFI-BUILDER-UX-002 / P0 approved UX (board 04): a card states a status only when there is something to do — a draft or a step that needs
  // attention. "Configured" is shown once, as the workflow's state in the Canvas header, never repeated on each card.
  const status = card.inspection || card.cardStatus?.kind === 'configured' ? undefined : card.cardStatus;
  // Board 05: a step that genuinely has no network yet (never inferred from a network that merely differs from the wallet's).
  const networkPending = !card.inspection && (Boolean(card.networkPending) || !card.summary.chain.trim() || card.summary.chain.trim() === 'Network not specified');
  // The provider · network line names networks without chain numbers (`Uniswap · Base`).
  const chainLabel = card.summary.chain.split(' → ').map(side => side.replace(/ \(\d+\)$/, '').trim()).join(' → ');
  const execution = card.execution && card.execution.visual !== 'waiting' ? card.execution : undefined;
  const content = <div className={`flow-card composer-card ${card.selected ? 'active' : ''}`} data-state={card.inspection || quietAmount ? undefined : card.validation.tone} data-card-status={status?.kind} data-network-pending={networkPending || undefined}
    data-execution={card.execution?.visual} data-position-operation={card.summary.position?.management.operation}>
      <Handle id="input" type="target" position={card.vertical ? Position.Top : Position.Left} isConnectable={!card.inspection && Boolean(card.connectable)}/>
      {execution && <CanvasExecutionBadge execution={execution} vertical={card.vertical}/>}
      <div className="composer-card-head">
      <strong className="composer-action-title"><span className="composer-step-number">{tr(card.step)}</span><span className="composer-step-dot">. </span><span className="composer-action-name">{tr(card.summary.action)}</span><ActionIcon action={ACTION_NAME_ICONS[card.summary.action] ?? (card.summary.position ? 'pool' : 'action')}/></strong>
      {poolCard ? null : <span className="composer-metadata">
        <span className="composer-provider" title={estimate?.provider ? tr('Estimate from {0}', estimate.provider) : undefined}>
          {tr(estimate?.provider || card.summary.provider.replace(/Cross-chain Router/g, 'Router') || 'Provider not specified')}</span>
        {networkPending ? <>{tr(' · ')}<span className="composer-network-pending-chip">{tr('Network?')}</span></>
          : <>{tr(' · ')}<span className="composer-chain">{tr(chainLabel)}</span></>}
      </span>}
      {headTools && card.selected && !card.inspection && <span className="composer-head-tools nodrag nopan" onClick={event => event.stopPropagation()}>{headTools.tools}</span>}
      </div>
      {poolCard && <PoolProviderSelector provider={card.summary.provider} chain={card.summary.chain}/>}
      {!card.inspection && card.actionSelection?.onProtocol && (card.actionSelection.protocols?.length ?? 0) > 1 && <LendingProtocolSelector protocols={card.actionSelection.protocols!}
        selected={card.actionSelection.selection.protocol} onSelect={protocol => { setAmountError(null); card.actionSelection!.onProtocol!(protocol); }}/>}
      {!card.inspection && card.actionSelection?.onMarket && (card.actionSelection.markets?.length ?? 0) > 1 && <LendingMarketSelector markets={card.actionSelection.markets!}
        selected={card.actionSelection.selection.market} onSelect={market => { setAmountError(null); card.actionSelection!.onMarket!(market); }}/>}
      {!card.inspection && card.batchPayment ? <BatchPaymentFields batch={card.batchPayment}/> : card.inspection ? <>
        {card.summary.liquidityValues ? <ValuePair relationship="contribution">
          {card.summary.liquidityValues.map((value, index) => <ValueBox key={value.token} readOnly round source={index === 0} amount={value.amount} token={value.token} network={sourceNetwork}
            label={`${index === 0 ? 'First' : 'Second'} liquidity asset amount`} hint="Configured liquidity contribution" fiatFirst={false} onFiatFirstChange={setFiatFirst}/>)}
        </ValuePair> : <div className={pairDestination ? 'composer-value-pair' : undefined}>
          {amountParts ? <ValueBox readOnly round source amount={amountParts[1]} token={amountParts[2]!} network={sourceNetwork} hint={card.summary.amount} fiatFirst={false} onFiatFirstChange={setFiatFirst}/>
            : <span className="numeric composer-amount">{tr(card.summary.amount)}</span>}
          {pairDestination && <><span className="composer-value-arrow" aria-hidden="true">↓</span>{received ? <ValueBox readOnly round token={pairDestination} network={destinationNetwork}
            amount={received.amount} hint={received.label} fiatFirst={false} onFiatFirstChange={setFiatFirst}/>
            : <ValueBox readOnly round token={pairDestination} network={destinationNetwork}
            {...estimate ?? expiredEstimate ? { amount: (estimate ?? expiredEstimate)!.expected } : {}} loading={quote.status === 'calculating' && !completed} hint={estimate ? 'Estimated output; simulate before review' : expiredEstimate ? 'Quote expired: updating' : 'Output estimate unavailable'} fiatFirst={false} onFiatFirstChange={setFiatFirst}/>}</>}
        </div>}
        {pairDestination && received && <span className="composer-quote-note composer-received-note" role="status" data-received="true">{tr(received.label)}</span>}
        {pairDestination && expiredEstimate && !received && <span className="composer-quote-note composer-quote-expired" role="status" data-quote-expired="true">{tr(quoteFrozen ? 'Estimate from before execution' : 'Quote expired: updating')}</span>}
        {/* BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P0-07): the Simulate plan shows the same shared live quote as Build, or why there is none. */}
        {/* BUILD-FLOFI-UX-FIX-003: only a quote that could not be produced is explained, in plain words; provider names, quality labels and "calculating"
            text stay off the card (the destination box shows the estimate or a quiet placeholder). Fees, the chosen route and risks are shown at Review. */}
        {pairDestination && !completed && quote.status === 'unavailable' && <span className="composer-quote-note" role="status" title={quote.code ? [quote.code, quote.correlationId].filter(Boolean).join(' · ') : undefined}>
          {tr(buildEstimateFailureMessage(quote.code ?? 'ESTIMATE_UNAVAILABLE'))}
          {buildEstimateFailureReference(quote.code) && <> <small className="composer-quote-reference">{tr('Reference {0}', buildEstimateFailureReference(quote.code)!)}</small></>}</span>}
        {/* A route FloFi can only quote (not execute) is never shown as if it could run: one plain sentence, no provider jargon. */}
        {pairDestination && estimate?.bridge?.execution === 'QUOTE_ONLY' && <span className="composer-quote-note" role="status">{quoteOnlyEstimateMessage(estimate.bridge, language)}</span>}
      </>        : amountBox ? <AmountContainer className="composer-amount-form nodrag nopan"
        onKeyDown={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); commitAmount(); }}
        // Leaving this step (pointer or touch: a decimal keypad may have no Enter key) applies a valid draft too; focus within the step,
        // its pickers or its Canvas node (selecting the card) does not.
        onBlur={commitOnLeave}>
        <ValuePair relationship="directional" onInvert={stocksCard && onInvert ? invertPair : onInvert}>
        <ValueBox source caption="You send" amount={amountParts?.[1]} token={amountParts?.[2] ?? pairSource ?? '—'} {...stocksCard ? { label: 'Stocks amount', inputLabel: `Stocks amount (${amountParts?.[2] ?? pairSource ?? 'USDG'})` } : {}}
          assist={assistFor(sourceNetwork, amountParts?.[2] ?? pairSource)}
          network={sourceNetwork} editor={editor && directCommit && editor.changed && editor.onCancel ? { ...editor, onEscape: () => { setAmountError(null); editor.onCancel!(); } } : editor} invalid={Boolean(amountError)}
          {...stocksCard ? (card.stocks?.side === 'source' && stockEquity ? { equity: stockEquity } : {}) : { picker: picker('source') }}
          hint={editor ? 'Enter the source amount' : card.summary.amount} fiatFirst={fiatFirst} onFiatFirstChange={setFiatFirst}
          usd={usdLine(sourceNetwork, estimate?.usd?.input, usdState, language)}/>
        <ValueBox round caption={networkPending ? 'You receive' : received ? received.label : completed ? 'You receive' : 'You receive, approximately'} {...networkPending ? { placeholder: 'calculated after the network' } : {}}
          amount={networkPending ? undefined : received?.amount ?? estimate?.expected ?? expiredEstimate?.expected ?? (quote.status === 'calculating' && !completed ? undefined : '—')} loading={!networkPending && !received && !completed && quote.status === 'calculating' && !estimate} token={pairDestination ?? '—'} network={destinationNetwork}
          {...stocksCard ? (card.stocks?.side === 'destination' && stockEquity ? { equity: stockEquity } : {}) : { picker: picker('destination') }}
          hint={received ? received.label : 'Estimated output; simulate before review'} fiatFirst={fiatFirst} onFiatFirstChange={setFiatFirst}
          {...received ? {} : { usd: usdLine(destinationNetwork, estimate?.usd?.output, usdState, language) }}/>
        </ValuePair>
        {networkPending && <span className="composer-quote-note composer-network-pending-note" role="status"><span className="composer-network-pending-dot" aria-hidden="true"/>{tr('Choose the network in the chat')}</span>}
        {/* BUILD-FLOFI-UX-FIX-003: the card says only what the owner must act on — mismatched networks, or why no estimate could be produced — in plain
            words. Provider names, "approximate", builder/quote-only labels and the provider candidate list stay internal; Review shows the route and fees. */}
        {!networkPending && (card.networkSelection?.valid === false || !completed && quote.status === 'unavailable') && <span className="composer-quote-note" role="status"
          title={quote.status === 'unavailable' && quote.code ? [quote.code, quote.correlationId].filter(Boolean).join(' · ') : undefined}>
          {card.networkSelection?.valid === false ? tr('Choose matching networks') : tr(buildEstimateFailureMessage(quote.status === 'unavailable' ? quote.code ?? 'ESTIMATE_UNAVAILABLE' : 'ESTIMATE_UNAVAILABLE'))}
          {card.networkSelection?.valid !== false && quote.status === 'unavailable' && buildEstimateFailureReference(quote.code) && <> <small className="composer-quote-reference">{tr('Reference {0}', buildEstimateFailureReference(quote.code)!)}</small></>}</span>}
        {card.networkSelection?.valid !== false && estimate?.bridge?.execution === 'QUOTE_ONLY' && <span className="composer-quote-note" role="status">{quoteOnlyEstimateMessage(estimate.bridge, language)}</span>}
        {received ? <span className="composer-quote-note composer-received-note" role="status" data-received="true">{tr(received.label)}</span>
          : expiredEstimate && <span className="composer-quote-note composer-quote-expired" role="status" data-quote-expired="true">{tr(quoteFrozen ? 'Estimate from before execution' : 'Quote expired: updating')}</span>}
        {!amountParts && card.networkSelection?.valid !== false && quote.status !== 'unavailable' && card.summary.amount && <span className="composer-quote-note">{tr(card.summary.amount)}</span>}
        {editor?.changed && (directCommit ? (simulateHint || editor.onCancel) && <div className="composer-amount-actions composer-amount-direct">
          {simulateHint && <span className="composer-amount-hint">{tr("Simulate applies this change")}</span>}
          {editor.onCancel && <button type="button" className="composer-amount-cancel" onClick={() => { setAmountError(null); editor.onCancel!(); }}>{tr("Cancel")}</button>}
        </div> : reviewedByForm && !card.contextualProposal ? editor.onCancel ? <div className="composer-amount-actions">
          <button type="button" className="composer-amount-cancel" onClick={() => { setAmountError(null); editor.onCancel!(); }}>{tr("Cancel")}</button>
        </div> : null : <div className="composer-amount-actions">
          <button type="submit" className="composer-amount-review" disabled={card.networkSelection?.valid === false || card.actionSelection?.valid === false}>{tr("Review amount")}</button>
          {card.contextualProposal ? <ProposalReviewArtifact portalFromCard canApply={editor.canApply} onApply={editor.onApply}/>
            : <button type="button" className="composer-amount-apply" disabled={!editor.canApply} onClick={editor.onApply}>{tr("Apply amount")}</button>}
          {editor.onCancel && <button type="button" className="composer-amount-cancel" onClick={editor.onCancel}>{tr("Cancel")}</button>}
        </div>)}
        {amountError && <span className="composer-amount-error" role="alert">{tr(amountError)}</span>}
      </AmountContainer> : poolValues?.length === 2 ? <ValuePair relationship="contribution" className="nodrag nopan">
        <ValueBox source label="First liquidity asset amount" inputLabel={`First liquidity amount (${poolValues[0]!.token})`} amount={poolValues[0]!.amount} token={poolValues[0]!.token} network={sourceNetwork} hint="First liquidity contribution" fiatFirst={fiatFirst} onFiatFirstChange={setFiatFirst} usd={poolValues[0]!.token !== poolValues[1]!.token ? amountUsd(sourceNetwork, poolValues[0]!.token, poolValues[0]!.amount) : usdLine(sourceNetwork, null, { status: 'none' }, language)}
          picker={picker('source')} editor={card.poolProposal ? { value: poolValues[0]!.amount, formId: card.poolProposal.formId, onChange: amount => poolContributions.edit(0, amount) } : undefined}/>
        <ValueBox label="Second liquidity asset amount" inputLabel={`Second liquidity amount (${poolValues[1]!.token})`} amount={poolValues[1]!.amount} token={poolValues[1]!.token} network={sourceNetwork} hint="Second liquidity contribution" fiatFirst={fiatFirst} onFiatFirstChange={setFiatFirst} usd={poolValues[0]!.token !== poolValues[1]!.token ? amountUsd(sourceNetwork, poolValues[1]!.token, poolValues[1]!.amount) : usdLine(sourceNetwork, null, { status: 'none' }, language)}
          picker={picker('destination')} editor={card.poolProposal ? { value: poolValues[1]!.amount, formId: card.poolProposal.formId, onChange: amount => poolContributions.edit(1, amount) } : undefined}/>
      </ValuePair> : !card.inspection && ['Supply', 'Borrow', 'Repay', 'Withdraw', 'Send'].includes(card.summary.action) && (amountParts || editor)
        ? (() => {
          // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a FULL repay's amount is the most it may spend; a FULL withdrawal's is only the expected amount.
          const fields = <><ValueBox source caption={card.summary.amountKind === 'MAXIMUM' ? 'You send at most' : card.summary.amountKind === 'EXPECTED' ? 'You receive everything (expected)'
            : ['Borrow', 'Withdraw'].includes(card.summary.action) ? 'You receive' : 'You send'} fiatFirst={fiatFirst} onFiatFirstChange={setFiatFirst} usd={amountUsd(sourceNetwork, amountParts?.[2] ?? '', editor?.value ?? amountParts?.[1])} amount={amountParts?.[1]} token={amountParts?.[2] ?? 'USDC'} tokenAddress={card.actionSelection?.assetAddress} network={sourceNetwork} picker={picker('source')}
            assist={assistFor(sourceNetwork, amountParts?.[2], card.actionSelection?.assetAddress)}
            editor={editor && directCommit && editor.changed && editor.onCancel ? { ...editor, onEscape: () => { setAmountError(null); editor.onCancel!(); } } : editor} invalid={directCommit && Boolean(amountError)} hint={editor ? 'Enter the source amount' : card.summary.amount}/>
          {card.funding && <span className="composer-quote-note composer-funding-note" role="status" data-changed={card.funding.changed || card.funding.protocolChanged ? true : undefined}>{card.funding.changed
            ? tr('Step {0} delivers {1} on {2}: this step will no longer be funded by it.', card.funding.step, card.funding.symbol, card.funding.network)
            : card.funding.protocolChanged ? tr('Funded by step {0}: still spends the {1} it delivers, now on {2}.', card.funding.step, card.funding.symbol, card.funding.protocolChanged)
            : tr('Funded by step {0}: spends the {1} it delivers.', card.funding.step, card.funding.symbol)}</span>}</>;
          // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: an ordinary Aave amount edit has the card's own form, exactly like Swap and Bridge: Enter (or
          // leaving the step) applies it directly; a reviewed edit keeps the external review form and its Review button.
          if (!(editor && directCommit)) return fields;
          return <form className="composer-amount-form composer-lending-amount-form nodrag nopan" onKeyDown={event => event.stopPropagation()}
            onSubmit={event => { event.preventDefault(); commitAmount(); }} onBlur={commitOnLeave}>
            {fields}
            {editor.changed && (simulateHint || editor.onCancel) && <div className="composer-amount-actions composer-amount-direct">
              {simulateHint && <span className="composer-amount-hint">{tr("Simulate applies this change")}</span>}
              {editor.onCancel && <button type="button" className="composer-amount-cancel" onClick={() => { setAmountError(null); editor.onCancel!(); }}>{tr("Cancel")}</button>}
            </div>}
            {amountError && <span className="composer-amount-error" role="alert">{tr(amountError)}</span>}
          </form>;
        })()
        : <span className="numeric composer-amount">{tr(card.summary.amount)}</span>}
      {!card.funding && card.provenance && <span className="composer-quote-note composer-provenance-note" data-provenance={card.provenance.state}>
        {tr(card.provenance.message, card.provenance.step)}</span>}
      {!card.inspection && card.recipient && <RecipientField recipient={card.recipient} formId={card.supplyProposal?.formId}
        onCommit={directCommit ? commitAmount : undefined} onLeave={directCommit ? commitOnLeave : undefined}/>}
      {PrivateTransfer && pickerPresentation && !card.inspection && !quoteFrozen && selection?.action === 'transfer' && selection.network === 'Solana'
        && (selection.from === 'SOL' || selection.from === 'USDC' || selection.from === 'USDT') &&
        <div className="composer-message nodrag nopan" onClick={event => event.stopPropagation()}>
          <span className="composer-message-note">{language === 'PT' ? 'Transferência pública' : 'Public transfer'}</span>
          <button type="button" className="ux-link" aria-haspopup="dialog" onClick={event => setPrivateTransferHost(event.currentTarget.closest<HTMLElement>('[data-appv2]'))}>
            {language === 'PT' ? 'Enviar de forma privada' : 'Send privately'}</button>
          {privateTransferHost && <Suspense fallback={<span role="status">{language === 'PT' ? 'Abrindo…' : 'Opening…'}</span>}>
            <PrivateTransfer host={privateTransferHost} asset={selection.from} language={language === 'PT' ? 'PT' : 'EN'} close={() => setPrivateTransferHost(null)}/>
          </Suspense>}
        </div>}
      {!card.inspection && card.message && <MessageField message={card.message}/>}
      {/* Review round 2: a destination drafted alone says how it applies (Simulate) and can be cancelled with the card's own cancel, which clears the
          recipient draft; with an amount draft the amount form already says both. */}
      {!card.inspection && card.destination && <DestinationField destination={card.destination}
        onCommit={directCommit ? commitAmount : undefined} onLeave={directCommit ? commitOnLeave : undefined}
        simulates={editor?.simulates} pending={Boolean(card.destination.changed && !editor?.changed)} onCancel={editor?.onCancel ? () => { setAmountError(null); editor.onCancel!(); } : undefined}/>}
      {!card.inspection && card.supplyProposal && <div className="composer-amount-actions composer-supply-actions nodrag nopan" onClick={event => event.stopPropagation()}>
        <button type="submit" form={card.supplyProposal.formId} className="composer-amount-review" title={card.recipient && card.recipient.status !== 'valid' ? tr('Enter the recipient address.') : undefined}
          disabled={!card.supplyProposal.canReview || card.actionSelection?.valid === false || Boolean(card.recipient && card.recipient.status !== 'valid')}>{tr(card.supplyProposal.reviewLabel ?? 'Review Supply change')}</button>
        {card.supplyProposal.hasProposal && (card.contextualProposal ? <ProposalReviewArtifact portalFromCard canApply={card.supplyProposal.canApply} onApply={card.supplyProposal.onApply}/>
          : <button type="button" className="composer-amount-apply" disabled={!card.supplyProposal.canApply} onClick={card.supplyProposal.onApply}>{tr("Apply proposal")}</button>)}
      </div>}
      {!amountBox && !poolCard && !(card.batchPayment && !card.inspection) && (!card.inspection || !pairDestination) && pair && <span className={card.summary.detail ? 'composer-detail' : 'composer-bridge-pair'}>{tr(pair)}</span>}
      {poolCard && <div className="composer-pool-controls">
        {poolMode === 'Price' && <PoolPriceRange percent={poolRange.percent} preset={poolRange.preset} extent={poolRange.extent} reference={poolRange.reference} onChange={poolRange.edit}/>}
        <div className="composer-pool-control-row">{poolMode === 'Price' && (poolRange.preset && poolRange.preset !== 'Estável'
          ? <button type="button" className="composer-pool-custom-box composer-pool-preset-summary nodrag nopan" aria-label={tr("Edit custom range")} onClick={event => { event.stopPropagation(); poolRange.edit(poolRange.percent); }}><span>{tr("Custom")}</span><span>{tr(priceStrategies.find(preset => preset.title === poolRange.preset)!.range)}</span></button>
          : <PoolCustomRange card={card.poolProposal?.nodeId} value={poolRange.percent} onChange={poolRange.edit}/>)}<PoolRangeSelector mode={poolMode} priced={poolRange.priced} onChange={changePoolMode}/></div>
        {card.poolProposal && <div className="composer-amount-actions nodrag nopan" onClick={event => event.stopPropagation()}>
          <button type="submit" form={card.poolProposal.formId} className="composer-amount-review" disabled={!card.poolProposal.canReview || card.actionSelection?.valid === false || (poolRange.edited && !poolRange.reference)}>{tr("Review")}</button>
          {card.contextualProposal ? <ProposalReviewArtifact portalFromCard canApply={card.poolProposal.canApply && (!poolRange.edited || poolRange.reviewCurrent)} onApply={() => { card.poolProposal!.onApply(); poolRange.reset(); }}/>
            : <button type="button" className="composer-amount-apply" disabled={!card.poolProposal.canApply || (poolRange.edited && !poolRange.reviewCurrent)} onClick={() => { card.poolProposal!.onApply(); poolRange.reset(); }}>{tr("Apply")}</button>}
        </div>}
      </div>}
      {card.summary.risk && <span className="flow-card-risk">{tr(card.summary.risk)}</span>}
      {/* BUILD-FLOFI-BUILDER-UX-002: compact summary rows, only for facts the step holds (configured maximum slippage, liquidity fee tier).
          Nothing estimated, quoted or inferred is shown here; quotes stay in the value boxes and fees and routes at Review. */}
      {/* P0 approved UX (board 04): the configured slippage limit, in plain words ("Max price difference: 1%"), with Adjust opening the card's existing
          settings (where the real limit is changed). The value is the step's own configured limit; nothing here edits it. */}
      {!card.inspection && card.params?.length ? <div className="composer-params">
        {card.params.map(param => param.key === 'slippage' ? <p key={param.key} className="composer-param composer-price-difference" data-param="slippage">
          <span>{tr('Max price difference: {0}', priceDifference(param.value))}</span>
          {card.onOpenSettings && <button type="button" className="composer-adjust nodrag nopan" aria-haspopup="dialog" aria-expanded={Boolean(card.settingsOpen)}
            aria-label={tr('Adjust max price difference')} onClick={event => { event.stopPropagation(); card.onOpenSettings?.(); }}>{tr('Adjust')}</button>}
        </p> : <p key={param.key} className="composer-param" data-param={param.key}><span>{tr('Fee tier')}</span><span className="numeric">{param.value}</span></p>)}
      </div> : null}
      {(status || !card.inspection) && <div className="composer-foot">
        {!card.inspection && <button type="button" className="composer-selected nodrag nopan" aria-haspopup="dialog" aria-expanded={Boolean(card.settingsOpen)} aria-label={tr("Action settings")}
          onClick={event => { event.stopPropagation(); card.onOpenSettings?.(); }} title={tr("Open this action's settings")}>{tr("Settings ")}<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m10 3-.5 3-2 1.2L4.7 6l-2 3.5 2.3 2v1l-2.3 2 2 3.5 2.8-1.2 2 1.2.5 3h4l.5-3 2-1.2 2.8 1.2 2-3.5-2.3-2v-1l2.3-2-2-3.5-2.8 1.2-2-1.2-.5-3Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>}
        {status && <span className="composer-status" data-card-status={status.kind} title={status.kind === 'attention' ? tr(status.detail) : undefined}><span className="composer-status-dot" aria-hidden="true"/>{tr(status.label)}<span className="sr-only">{`: ${tr(status.detail)}`}</span></span>}
      </div>}
      <Handle id="output" type="source" position={card.vertical ? Position.Bottom : Position.Right} isConnectable={!card.inspection && Boolean(card.connectable)}/>
    </div>;
  // BUILD-BASE-001: on an official-catalog network the editable picker also searches the whole validated catalog (swaps and pools: ERC-20s).
  const catalogNetwork = card.actionSelection && card.actionSelection.tokens[tokenPanel || 'source'].length > 1 ? networkIdentity(tokenNetwork) : null;
  const searchAction = card.actionSelection?.selection.action;
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-05): searching "ETH"/"Ether"/"Ethereum" on a swap finds the native coin — the same rule as
  // `profileHasToken`'s native-swap side (a native swap or a WETH9 wrap/unwrap, never WETH). Pools stay ERC-20 only.
  // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P01): a Solana mainnet swap searches the verified Solana catalog (Jupiter's exact-mint swap): any
  // classic SPL token is chosen by its exact `mint@decimals`; Token-2022 mints, which the swap runtime does not execute, are not offered.
  const solanaSwapSearch = tokenPanel && searchAction === 'swap' && tokenNetwork === 'Solana' && card.actionSelection && card.actionSelection.tokens[tokenPanel].length > 0
    ? { chain: SOLANA_MAINNET_CHAIN, accept: () => false, solanaAccept: (asset: SolanaCatalogAsset) => asset.program !== 'TOKEN_2022',
      onSelect: (reference: string) => card.actionSelection!.onToken(tokenPanel, reference) } : undefined;
  const tokenSearch = tokenPanel && catalogNetwork?.catalog && (searchAction === 'swap' || searchAction === 'pool' || (searchAction === 'transfer' && tokenPanel === 'source'))
    ? { chain: catalogNetwork.chain, accept: (asset: CanonicalAsset) => searchAction === 'transfer' || asset.kind === 'ERC20'
      || (searchAction === 'swap' && asset.kind === 'NATIVE' && asset.symbol === 'ETH'),
      onSelect: (symbol: string) => card.actionSelection!.onToken(tokenPanel, symbol) } : solanaSwapSearch;
  // P01: an exact Solana mint chosen through the search is matched by its reference (the card itself shows its verified label).
  const solanaReferenceSide = solanaSwapSearch ? (tokenPanel === 'source' ? card.actionSelection?.selection.from : card.actionSelection?.selection.to) : undefined;
  const tokens = tokenPanel && tokenSymbol && <AssetNetworkPicker key={tokenPanel + tokenNetwork} id={tokenPanelId} side={tokenPanel} symbol={tokenSymbol} network={tokenNetwork}
    selectedReference={solanaReferenceSide}
    tokens={tokenOptions} networks={card.actionSelection?.networks ?? []} onCollapse={collapseTokens} search={tokenSearch} lending={tokenPanel === 'source' ? card.actionSelection?.lending : undefined}
    onMarketChange={card.actionSelection?.onMarket ? market => { setAmountError(null); card.actionSelection!.onMarket!(market); } : undefined}
    onTokenChange={symbol => { if (card.actionSelection) card.actionSelection.onToken(tokenPanel, symbol); else card.tokenSelection?.onSelect(tokenPanel, symbol); }}
    onNetworkChange={network => { card.actionSelection?.onNetwork(network); setAmountError(null); if (poolCard) poolRange.reset(); }}/>;
  const bridgeKey = universalKeyOfCanvasLabel(bridgeNetwork);
  // A network change can clear an incompatible asset; keep the picker available for the required new selection.
  const bridge = bridgePanel && <AssetNetworkPicker bridge key={bridgePanel + bridgeNetwork} id={bridgePanelId} side={bridgePanel} symbol={bridgeSymbol ?? ''} network={bridgeNetwork}
    tokens={card.tokenSelection?.[bridgePanel] ?? (bridgeSymbol ? [bridgeSymbol] : [])} networks={card.networkSelection?.[bridgePanel] ?? [bridgeNetwork]} unavailable={card.networkSelection?.unavailable}
    selectedReference={card.tokenSelection?.references?.[bridgePanel]}
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): from Bitcoin, the received asset is one of the verified shortcuts only (no catalog search).
    search={bridgeKey && UNIVERSAL_NETWORKS[bridgeKey].ecosystem !== 'BITCOIN' && !(bridgePanel === 'destination' && sourceNetwork === 'Bitcoin') && card.tokenSelection ? { chain: UNIVERSAL_NETWORKS[bridgeKey].chain, accept: () => true, identity: true, onSelect: reference => card.tokenSelection!.onSelect(bridgePanel, reference) } : undefined}
    onTokenChange={symbol => card.tokenSelection?.onSelect(bridgePanel, symbol)}
    onNetworkChange={network => { card.networkSelection?.onSelect(bridgePanel, network); setAmountError(null); }} onCollapse={collapseBridge}/>;
  const stocks = stocksPanelOpen && card.stocks?.onEquityChange && <StocksPanel id={stocksPanelId} equity={card.stocks.equity} onChange={equity => {
      setAmountError(null);
      card.stocks?.onEquityChange?.(equity);
    }} onCollapse={() => setStocksPanelOpen(false)}/>;
  // APPV2: with a presentation that animates its panels, a closed panel stays for its closing animation (otherwise each goes at once, as before).
  const tokensShown = useClosingPanel(tokens, pickerPresentation?.exitMs), bridgeShown = useClosingPanel(bridge, pickerPresentation?.exitMs);
  const stocksShown = useClosingPanel(stocks, pickerPresentation?.exitMs);
  return poolCard ? <div ref={poolNodeRef} className="composer-pool-node">{tr(content)}{tr(tokensShown)}{poolPanelOpen && poolMode === 'Price' && <PoolPricePanel strategy={poolRange.preset} onSelect={poolRange.selectPreset} onCollapse={() => setPoolPanelOpen(false)}/>}</div> : card.stocks ? <div ref={poolNodeRef} className="composer-stocks-node">{tr(content)}
    {stocksShown}
  </div> : !card.inspection && (amountBox || ['Supply', 'Borrow', 'Repay', 'Withdraw', 'Send'].includes(card.summary.action)) ? <div ref={poolNodeRef} className="composer-token-node">{tr(content)}{tr(tokensShown)}{tr(bridgeShown)}</div> : content;
}
