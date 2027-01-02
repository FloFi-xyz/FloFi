// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { EXECUTION_PHASE_LABEL } from '../domain/execution-phase';
import { JUPITER_PERPS_MATERIAL_DETAILS } from '../domain/jupiter-perps-presentation';
import { FUNDING_REDUCED } from '../domain/sequence-presentation';
import { CHARGED_FEE_LABEL, REVIEW_COST_AND_RISK_DETAILS } from '../domain/simulation-presentation';
import { useEffect, useId } from 'react';
import { translate, useLocale } from '../i18n/locale';
import { sumByAsset, type ConversationLanguage, type ConversationReview } from '../domain/conversation-lifecycle';
import { shortDecimal } from '../domain/review-block';
import { isIncludedNetworkFee, paidToPimlicoNote } from '../domain/gas-payment';
import { networkChoiceOptions, networkOfOption } from '../domain/approved-ux';
import { networkFunds } from '../domain/network-funds';
import { useKeptPortfolio } from '../appv2/portfolio-store';
import { useOptionalBuild009Wallet } from '../state/build009-wallet-store';
import { walletChainRef } from '../wallet/evm-networks';
import { integrationOf, NetworkBrandIcon, ProviderMark } from './brand-icon';
import { PLATFORM_FEE_PERCENT_LABEL, PLATFORM_FEE_PERCENT_LABEL_PT } from '../platform-fee/policy';
import { loadSavedRecipients, savedRecipientForAddress, useSavedRecipients } from '../state/saved-recipients-store';
import { permissionText } from '../domain/token-amount-display';

export { networkChoiceOptions };
/**
 * The connected wallet's network, when it is one of the answers, is listed first and marked; every other answer keeps FloFi's order. Nothing is
 * chosen here: the person still picks one.
 */
export function orderNetworkChoices(options: readonly string[], walletChain: string | null | undefined): { readonly options: readonly string[]; readonly wallet: string | null } {
  const wallet = walletChain ? options.find(option => networkOfOption(option)?.chain === walletChain) ?? null : null;
  return { options: wallet ? [wallet, ...options.filter(option => option !== wallet)] : options, wallet };
}
/**
 * P0 approved UX (board 05): the answers to "Which network…?" as a vertical list of network buttons (icon and name). Each button sends exactly
 * the answer text FloFi offered, as a chip did before; the wallet's network is tagged "Your wallet" but never selected for the person. The
 * wallet's network is read (read-only) from the shell's EVM wallet where one is provided; `walletChain` (a CAIP-2 chain) overrides it.
 */
export function NetworkChoices({ options, walletChain, disabled, spends = null, onPick }: { options: readonly string[]; walletChain?: string | null | undefined; disabled?: boolean | undefined;
  /** P11 (BUILD-FLOFI-PRODUCT-FIX-010): the token the request spends, so each network says what the wallet holds of it, and that it holds none when so. */ spends?: string | null | undefined;
  onPick(option: string): void }) {
  const { t: tr, language } = useLocale();
  const tag = useId(), funded = useId();
  const wallet = useOptionalBuild009Wallet(), { portfolio, failed } = useKeptPortfolio();
  const funds = spends ? networkFunds(options, spends, failed ? null : portfolio, language === 'PT' ? 'PT' : 'EN') : null;
  const ordered = orderNetworkChoices(options, walletChain === undefined ? walletChainRef(wallet?.chainId) : walletChain);
  return <div className="conversation-network-choices" role="group" aria-label={tr('Choose a network')}>
    {funds?.none && <p className="conversation-network-funds" role="note">{tr('Your wallet holds no {0} on these networks. Buy or bring {0} first, or swap another token.', spends!)}</p>}
    {ordered.options.map((option, index) => {
      const walletNetwork = option === ordered.wallet, balance = funds?.held.get(option) ?? null;
      return <button key={option} type="button" className="conversation-network-choice" data-wallet={walletNetwork || undefined} disabled={disabled}
        aria-label={option} aria-describedby={[...walletNetwork ? [tag] : [], ...balance ? [`${funded}-${index}`] : []].join(' ') || undefined} onClick={() => onPick(option)}>
        <span className="conversation-network-icon" aria-hidden="true"><NetworkBrandIcon network={networkOfOption(option)?.name ?? option}/></span>
        <span className="conversation-network-name">{option}</span>
        {balance && <span id={`${funded}-${index}`} className="conversation-network-balance">{balance}</span>}
        {walletNetwork && <span id={tag} className="conversation-network-wallet">{tr('Your wallet')}</span>}
      </button>;
    })}
  </div>;
}

/**
 * BUILD-FLOFI-MAINNET-EXEC-002: a decimal amount written "<number> <symbol>", shortened to six significant digits (`shortDecimal`): `down` for what
 * is received or guaranteed (never overstated), `up` for what is sent or paid at most (never understated). Anything else is returned unchanged.
 */
export function shortAmount(value: string, mode: 'down' | 'up'): string {
  const match = /^(\d+)(?:\.(\d+))? (\S.*)$/.exec(value.trim());
  if (!match) return value;
  const fraction = match[2] ?? '';
  return `${shortDecimal(BigInt(match[1]! + fraction).toString(), fraction.length, mode)} ${match[3]}`;
}
const NETWORK_FEE = /network|gas|execution fee/i;
/**
 * BUILD-FLOFI-MAINNET-EXEC-002: the compact network fee — the estimate and the maximum, each summed per asset and shortened up. Review round 2:
 * `unreadable` says a network-fee amount could not be read (`sumByAsset`); the row then states the exact lines instead of showing a sum that
 * silently leaves that amount out (which would understate what is paid).
 */
export function compactNetworkFee(fees: readonly ConversationReview['fees'][number][]): { readonly estimate: string | null; readonly maximum: string | null; readonly unreadable: boolean;
  /** BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a network fee taken out of the swap itself (0x Gasless), shown visibly instead of dropped. */
  readonly included?: string } {
  const network = fees.filter(line => NETWORK_FEE.test(line.label));
  let unreadable = false;
  const sum = (treatment: string, lines = network) => { const values = lines.filter(line => line.treatment === treatment).map(line => line.value);
    const summed = sumByAsset(values); if (summed.unreadable) unreadable = true;
    return summed.sums.length ? summed.sums.map(value => shortAmount(value, 'up')).join(' + ') : null; };
  const estimate = sum('ADDITIONAL'), maximum = sum('CEILING'), included = sum('INCLUDED', network.filter(isIncludedNetworkFee));
  return { estimate, maximum, unreadable, ...included ? { included } : {} };
}
/**
 * BUILD-FLOFI-MAINNET-EXEC-002 review round 2: the step details that stay visible in the compact block (they change what the owner authorizes:
 * the Aave health factor after the step, a step already completed, how a step is funded and its bound amount, a Solana token's mint). Every
 * other detail line stays in the Review's records, not on the card. The labels are the simulation projection's own (`simulation-presentation.ts`).
 */
export const MATERIAL_STEP_DETAILS: readonly string[] = ['Health factor after', 'Step status', 'Funded by', 'Bound amount', 'Token mint',
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: how many wallet prompts a 0x Gasless swap needs, when more than one.
  'Signatures',
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a perpetual position's terms and protocol fees (the owner authorizes exactly these bounds).
  ...JUPITER_PERPS_MATERIAL_DETAILS,
  // V2 UX cleanup 001: what leaves the wallet, a spend ceiling and the risk after the step ('Health factor after' is already listed above).
  // FloFi's fee is the card's own line (`flofiFee`), once for the whole Review.
  ...REVIEW_COST_AND_RISK_DETAILS.filter(label => label !== 'Health factor after' && label !== CHARGED_FEE_LABEL), 'Maximum inputs'];
const materialDetail = (line: { readonly label: string }) => MATERIAL_STEP_DETAILS.includes(line.label);
/**
 * A step of the compact Review. `destinationOwned` (optional, review round 2): the step's producer says whether the destination is one of the
 * owner's own wallets; absent, the card compares it with the wallet it knows (`review.account`), and otherwise shows the address alone.
 */
export type CompactReviewStep = ConversationReview['steps'][number] & { readonly destinationOwned?: boolean };
const sameWallet = (a: string, b: string) => /^0x/i.test(a) && /^0x/i.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
/** Whether a token permission's value already names its token ("Exactly 2 USDC"), so the symbol is not written twice. */
const namesSymbol = (value: string, symbol: string) => ` ${value.replace(/\s+/g, ' ')} `.includes(` ${symbol} `);
/**
 * BUILD-FLOFI-CONVERSATIONAL-001: the Review the chat presents, in the language FloFi answered in. Every value is the existing simulation and Review
 * projection's own (no quote, price, fee or result is computed here); a value the simulation does not provide is labelled as not provided.
 * BUILD-FLOFI-MAINNET-EXEC-002 (owner request: "the Review in the chat is too long"): the visible part is one short block per step — network and
 * provider, Sends, Receives ≈, Minimum, Network fee, Destination (in full), material step details — plus the costs paid on top, FloFi's recorded
 * fee, token permissions and every warning that is not an evidence caveat. KAN-127c: the owner had Technical details removed (2026-12-28): non-material
 * details and evidence caveats are not on the card. BUILD-FLOFI-HARDENING-002 (P04): the max slippage, the fee a route takes out of the quote and how long the quote holds are limits
 * of what is authorized, so each has one short row, from the same projection. Nothing material is dropped: amounts are shortened in the safe direction, their full values in the title.
 */
export function ConversationReviewCard({ review, language }: { review: ConversationReview; language: ConversationLanguage }) {
  const t = (value: string, ...parameters: (string | number)[]) => translate(language, value, ...parameters);
  const sequence = review.sequence, simulated = review.steps[0];
  const fee = compactNetworkFee(review.fees), unknownNetwork = review.unknown.some(name => NETWORK_FEE.test(name));
  // Review round 2: an unreadable network-fee amount is never dropped from a sum. When the sum cannot be read, the
  // row then states each network-fee line exactly as the simulation gave it, so nothing paid is understated.
  const exactFees = () => review.fees.filter(line => NETWORK_FEE.test(line.label) && (line.treatment === 'ADDITIONAL' || line.treatment === 'CEILING' || isIncludedNetworkFee(line)))
    .map(line => line.treatment === 'CEILING' ? t('at most {0}', line.value) : isIncludedNetworkFee(line) ? t('{0}, included in the swap', line.value) : t('≈ {0}', line.value))
    .join(' · ') || t('Not provided by this simulation');
  const paidOnTop = fee.unreadable ? exactFees() : fee.estimate && fee.maximum ? t('≈ {0} · at most {1}', fee.estimate, fee.maximum) : fee.estimate ? t('≈ {0}', fee.estimate)
    : fee.maximum ? t('at most {0}', fee.maximum) : unknownNetwork && !fee.included ? t('Not provided by this simulation') : null;
  // ADR-0010: a fee 0x takes out of the swap is shown as such (included, in the swap's token), never hidden and never added on top.
  // ADR-0010 §4 review UX6: a fee paid in a token to Pimlico (Kora) says who is paid and in which token beside its amount.
  const pimlico = review.fees.map(paidToPimlicoNote).find((note): note is string => note !== null) ?? null;
  const networkFee = [paidOnTop, fee.included && !fee.unreadable ? t('{0}, included in the swap', fee.included) : null, pimlico ? t(pimlico) : null].filter(Boolean).join(' · ') || null;
  // Review round 2: the fee lines are the whole Review's, so a multi-step Review (not a step-by-step sequence) says its network fee once, after
  // the steps, instead of repeating the same total under every step. A single step (or a sequence's current step) keeps it in its block.
  const sharedFee = !sequence && review.steps.length > 1 ? networkFee : null, stepFee = sharedFee ? null : networkFee;
  // Costs paid on top of the amount sent that are not the network fee (an account deposit, a provider charge billed separately).
  const onTop = review.fees.filter(line => (line.treatment === 'ADDITIONAL' || line.treatment === 'CEILING') && !NETWORK_FEE.test(line.label));
  // Review round 2: the full destination (a shortened address invites look-alike mistakes), tagged when it is one of the owner's own wallets.
  const owned = (step: CompactReviewStep) => step.destinationOwned ?? Boolean(step.destination && review.account && sameWallet(step.destination, review.account));
  // BUILD-FLOFI-UNIFIED-COPILOT-001: DISPLAY ONLY — the signed-in account's saved name for the bound destination, when its canonical address is
  // exactly that destination. The full address stays the value shown and signed; nothing here derives an address from a name, and the name
  // never makes the destination "your wallet" or removes a warning.
  const saved = useSavedRecipients(), idle = saved.status === 'IDLE', destinations = review.steps.some(step => step.destination);
  useEffect(() => { if (destinations) void loadSavedRecipients({ ifStale: true }); }, [destinations, idle]);
  const savedName = (step: CompactReviewStep) => savedRecipientForAddress(step.destination, saved.recipients)?.label ?? null;
  /** Once: a perps position already says its own among its terms. */
  const slippageOf = (step: CompactReviewStep) => step.details.some(line => materialDetail(line) && /slippage/i.test(line.label)) ? null : step.slippage;
  // A fee inside the quoted output is never added to what is paid; a bitcoin payment has its own lines for it above.
  const inQuote = review.steps.some(step => step.resultLabel === 'Estimated BTC') ? [] : review.fees.filter(line => line.treatment === 'INCLUDED' && !isIncludedNetworkFee(line));
  const until = review.expiresAt === null ? null : new Date(review.expiresAt);
  const compact = (step: CompactReviewStep) => <dl className="conversation-review-compact">
    {/* A perps close sends nothing from the wallet: its input is the position it closes in full. */}
    {step.input !== '—' && !step.details.some(line => line.label === 'Maximum inputs') && <div><dt>{t(/^Close (?:Long|Short)$/.test(step.action) ? 'Closes' : 'Sends')}</dt><dd title={step.input}>{shortAmount(t(step.input), 'up')}</dd></div>}
    {step.result && <div><dt>{t(step.resultLabel === 'Expected pool contribution' || step.resultLabel === 'Estimated BTC' ? step.resultLabel : 'Receives')}</dt><dd title={step.result}>{/^\d/.test(step.result) ? t('≈ {0}', shortAmount(step.result, 'down')) : t(step.result)}</dd></div>}
    {step.minimum && <div><dt>{t('Minimum')}</dt><dd title={step.minimum}>{shortAmount(step.minimum, 'down')}</dd></div>}
    {slippageOf(step) && <div><dt>{t('Max slippage')}</dt><dd>{slippageOf(step)}</dd></div>}
    {stepFee && <div><dt>{t('Network fee')}</dt><dd>{stepFee}</dd></div>}
    {step.resultLabel === 'Estimated BTC' && review.fees.filter(line => line.treatment && ['COMPONENT', 'INCLUDED', 'OBLIGATION'].includes(line.treatment)).map(line =>
      <div key={`${line.label}:${line.value}`} data-wrap="true"><dt>{t(line.label)}</dt><dd>{shortAmount(line.value, 'up')} · {t(line.treatment === 'OBLIGATION'
        ? 'Recorded on completion. No charge in this route.' : line.treatment === 'COMPONENT' ? 'Part of the fees included in the quote.' : 'Included in the quoted output.')}</dd></div>)}
    {step.destination && <div data-wrap="true" data-destination-owned={owned(step) || undefined}><dt>{t('Destination')}</dt>
      <dd><code>{step.destination}</code>{owned(step) ? <span className="conversation-review-owned"> · {t('Your wallet')}</span> : null}
        {savedName(step) ? <span className="conversation-review-saved" data-saved-recipient="true" title={t('Your saved name for this address. It is not proof of who controls it.')}> · {savedName(step)}</span> : null}</dd></div>}
    {step.details.filter(materialDetail).map(line => <div key={`${line.label}:${line.value}`} data-wrap="true" data-detail={line.label}><dt>{t(line.label)}</dt>
      <dd title={line.amount ? line.value : undefined}>{line.label === 'Token mint' ? <code>{line.value}</code> : line.amount ? shortAmount(line.value, line.amount === 'down' ? 'down' : 'up') : t(line.value)}</dd></div>)}
  </dl>;
  const heading = (step: { readonly number: number; readonly action: string }, networks: string | null | undefined, provider: string | null | undefined) =>
    <div className="conversation-review-head"><ProviderMark provider={provider} action={step.action}/>
      <strong>{step.number}. {[t(step.action), networks, provider && provider !== '—' ? t(provider) : null].filter(Boolean).join(' · ')}</strong></div>;
  // Review round 2: an evidence-limit caveat (`technical`) is not on the card; every other warning, of any severity, stays visible.
  const visibleWarnings = review.warnings.filter(warning => warning.technical !== true);
  const feePercent = language === 'PT' ? PLATFORM_FEE_PERCENT_LABEL_PT : PLATFORM_FEE_PERCENT_LABEL;
  return <section className="conversation-review" aria-label={t('Workflow review')}>
    {/* BUILD-FLOFI-CHAT-E2E-FIX-002: a sequence lists every canonical action in order; only the current step is simulated now. */}
    {sequence ? <ol className="conversation-review-steps" aria-label={t('Workflow actions')}>{sequence.steps.map(step => <li key={step.number} data-sequence-state={step.state}>
      {heading(step, step.network, step.state === 'CURRENT' ? simulated?.provider : integrationOf(step.provider) ? step.provider : null)}
      {step.state === 'SETTLING' ? <span className="conversation-review-state">{t(EXECUTION_PHASE_LABEL.DELIVERED_SETTLING)}</span> : step.state === 'COMPLETED' ? <span className="conversation-review-state">{step.delivered ? t('Completed · {0} received', shortAmount(step.delivered, 'down')) : t('Completed')}</span>
        : step.state === 'NEXT' ? <span className="conversation-review-state">{step.amount ? `${t(step.amount)} · ` : ''}{t('Reviewed after step {0}', step.number - 1)}</span> : null}
      {step.funding && <span className="conversation-review-funding">{step.funding.bound ? step.funding.reduced ? t(FUNDING_REDUCED, step.funding.from, step.funding.bound, step.funding.cap) : t('Uses {1} from step {0}', step.funding.from, step.funding.bound)
        : t('Uses up to {1} from step {0}', step.funding.from, step.funding.cap)}</span>}
      {step.state === 'CURRENT' && simulated && compact(simulated)}
    </li>)}</ol>
    : <ol className="conversation-review-steps">{review.steps.map(step => <li key={step.number}>
      {heading(step, step.networks, step.provider)}
      {compact(step)}
    </li>)}</ol>}
    {(sharedFee || (review.flofiFee.recorded && review.flofiFee.charged) || onTop.length > 0 || inQuote.length > 0 || until || review.approvals.length > 0) && <dl className="conversation-review-compact conversation-review-extra">
      {sharedFee && <div data-shared-fee="true"><dt>{t('Network fee')}</dt><dd>{sharedFee}</dd></div>}
      {onTop.map(line => <div key={`${line.label}:${line.value}`}><dt>{t(line.label)}</dt><dd title={line.value}>{line.treatment === 'CEILING' ? t('at most {0}', shortAmount(line.value, 'up')) : t('≈ {0}', shortAmount(line.value, 'up'))}</dd></div>)}
      {inQuote.map(line => <div key={`${line.label}:${line.value}`} data-fee="included"><dt>{t(line.label)}</dt><dd title={line.value}>{/included/i.test(line.label) ? shortAmount(line.value, 'up') : t('{0}, included', shortAmount(line.value, 'up'))}</dd></div>)}
      {/* Review round 2: FloFi's own fee, when this route records it, is a visible line. */}
      {/* The FloFi fee is a visible cost line when it is charged; while collection is off nothing is charged and the card shows no fee line. */}
      {review.flofiFee.recorded && review.flofiFee.charged && <div data-flofi-fee="charged"><dt>{t('FloFi fee ({0})', feePercent)}</dt>
        <dd title={review.flofiFee.value}>{t(shortAmount(review.flofiFee.value, 'up'))}</dd></div>}
      {/* A token permission is material: always visible, exact amount and spender. Its value already names the token ("Exactly 2 USDC"); the symbol
          is added only to a value that does not ("Unlimited approval"). */}
      {review.approvals.map(approval => <div key={`${approval.symbol}:${approval.spender}`} data-permission="true"><dt>{t('Permission')}</dt>
        <dd>{permissionText(approval.value, language, t)}{namesSymbol(approval.value, approval.symbol) ? '' : ` ${approval.symbol}`} → {t(approval.spender)}</dd></div>)}
      {until && <div data-valid-until="true"><dt>{t('Valid until')}</dt><dd><time dateTime={until.toISOString()}>{until.toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit' })}</time></dd></div>}
    </dl>}
    {(visibleWarnings.length > 0 || sequence) && <ul className="conversation-review-warnings" aria-label={t('Risks and warnings')}>
      {sequence && <li data-severity="attention">{t('{0} separate wallet transactions. If a step fails or you stop, the steps already done are not undone.', sequence.total)}</li>}
      {visibleWarnings.map((warning, index) => <li key={index} data-severity={warning.severity}>{t(warning.message)}</li>)}</ul>}
  </section>;
}
