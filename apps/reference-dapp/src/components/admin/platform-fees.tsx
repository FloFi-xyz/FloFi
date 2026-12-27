// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (WS-REVENUE): the Overview's platform fee section (server component, no client script). It states the
 * canonical policy (0.80% per completed workflow), why collection is off (the first missing activation condition), and the ledger's aggregate facts:
 * rows per state, the fee owed and not collected per exact asset (native units shown exactly, never converted into money or summed across
 * tokens), collected fees (only from rows that carry collection transactions) and completed, accounted executions by origin. No identifier leaves.
 */
import type { FeeTotals } from '../../platform-fee/ledger';
import type { FeeActivation } from '../../platform-fee/activation';
import { PLATFORM_FEE_PERCENT_LABEL, PLATFORM_FEE_PERCENT_LABEL_PT } from '../../platform-fee/policy';
import { decimalOf } from '../../engine/workflow-bindings';
import { feeAssetSymbol } from '../../platform-fee/disclosure';
import { networkInfo } from '../../admin/analytics/networks';
import type { Language } from '../../i18n/language';
import { finopsCopy } from './finops-copy';

const COLLECTION_REASONS: Readonly<Record<string, string>> = {
  PLATFORM_FEE_COLLECTION_DISABLED: 'Collection is switched off.',
  PLATFORM_FEE_TREASURY_NOT_CONFIGURED: 'No treasury is configured.',
  PLATFORM_FEE_TREASURY_INVALID: 'The configured treasury is invalid.',
  PLATFORM_FEE_POLICY_NOT_APPROVED: 'The financial accounting policy is not approved.',
  PLATFORM_FEE_ACCOUNTING_NOT_ACTIVATED: 'Fee accounting is not activated.',
};
export const ORIGIN_LABELS: Readonly<Record<string, string>> = { web: 'FloFi Web (Chat or Editor)', web_chat: 'Web Chat', web_editor: 'Web Editor',
  legacy_web: 'Legacy Web (recovered history)', mcp_chatgpt: 'ChatGPT MCP', mcp_claude: 'Claude MCP', mcp_other: 'Unidentified MCP client', telegram: 'Telegram',
  developer_api: 'Developer API', automation: 'Automation', unknown: 'Unknown origin', unrecorded: 'Unknown origin' };
const STATES = ['DUE', 'COLLECTION_PENDING', 'COLLECTED', 'COLLECTION_FAILED', 'NOT_APPLICABLE', 'WAIVED', 'UNSUPPORTED'] as const;
// BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: under v3 a DUE row's fee was carried inside its own transaction and awaits its reconciled proof.
const STATE_LABELS: Readonly<Record<(typeof STATES)[number], string>> = { DUE: 'Carried in the transaction, awaiting proof', COLLECTION_PENDING: 'Collection pending',
  COLLECTED: 'Collected', COLLECTION_FAILED: 'Needs attention', NOT_APPLICABLE: 'No feeable principal', WAIVED: 'Waived (not completed)', UNSUPPORTED: 'Not accountable (never charged)' };
const ATTENTION_LABELS: Readonly<Record<string, string>> = { PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW: 'Fee proven on a workflow that did not complete',
  PLATFORM_FEE_COLLECTED_AMOUNT_MISMATCH: 'Moved amount differs from the authorized fee', PLATFORM_FEE_COLLECTED_WITHOUT_AUTHORIZATION: 'No matching fee authorization' };

export const assetLabel = (line: { chainId: string; address: string; decimals: number }) => {
  const symbol = feeAssetSymbol(line);
  return `${symbol ?? line.address.slice(0, 6) + '…' + line.address.slice(-4)} · ${networkInfo(line.chainId).name}`;
};

export function PlatformFees({ totals, activation, period, environment, language }: { totals: FeeTotals | null; activation: FeeActivation;
  period: string; environment: string; language: Language }) {
  const { copy, count } = finopsCopy(language);
  const dueLabel = language === 'PT' ? 'Prevista, sem prova de cobrança' : 'Expected, without collection proof';
  const accountingFrom = activation.accounting.from?.toISOString().replace('T', ' ').slice(0, 16);
  return <section className="admin-card" aria-labelledby="admin-fees">
    <header><h2 id="admin-fees">{copy('Platform fee')}</h2><p>{copy('{0} per completed workflow, on its independently introduced principal', language === 'PT' ? PLATFORM_FEE_PERCENT_LABEL_PT : PLATFORM_FEE_PERCENT_LABEL)}</p></header>
    <div className="admin-table-wrap"><table className="admin-table"><tbody>
      <tr><th scope="row">{copy('Ledger period')}</th><td>{period} <span className="admin-badge">{environment}</span></td></tr>
      <tr><th scope="row">{copy('Fee accounting')}</th><td>{activation.accounting.active && accountingFrom
        ? copy('Active for executions created from {0} UTC', accountingFrom) : <span className="admin-badge" data-tone="warn">{copy('Not activated')}</span>}</td></tr>
      <tr><th scope="row">{language === 'PT' ? 'Configuração de cobrança neste serviço' : 'Collection settings on this service'}</th><td>{activation.collection.code === null
        ? <span className="admin-badge" data-tone="good">{copy('Active')}</span>
        : <><span className="admin-badge" data-tone="warn">{copy('Not active')}</span>{' '}
          {copy(COLLECTION_REASONS[activation.collection.code] ?? activation.collection.code)} <code>{activation.collection.code}</code></>}</td></tr>
      {!totals ? <tr><th scope="row">{copy('Fee ledger')}</th><td><span className="admin-badge" data-tone="bad">{copy('Unavailable')}</span></td></tr>
        : !totals.migrated ? <tr><th scope="row">{copy('Fee ledger')}</th><td><span className="admin-badge">{copy('Not installed (migration 0037)')}</span></td></tr>
          : STATES.map(state => <tr key={state}><th scope="row">{state === 'DUE' ? dueLabel : copy(STATE_LABELS[state])}</th><td className="num">{count(totals.byState[state] ?? 0)}</td></tr>)}
    </tbody></table></div>
    {totals?.migrated && totals.dueByAsset.length ? <div className="admin-table-wrap"><table className="admin-table">
      <caption className="admin-sr">{dueLabel}</caption>
      <thead><tr><th scope="col">{copy('Asset')}</th><th scope="col" className="num">{dueLabel}</th><th scope="col" className="num">{copy('Executions')}</th></tr></thead>
      <tbody>{totals.dueByAsset.map(line => <tr key={[line.chainId, line.address, line.decimals].join('|')}><td>{assetLabel(line)}</td>
        <td className="num admin-mono">{decimalOf(BigInt(line.fee), line.decimals)}</td><td className="num">{count(line.executions)}</td></tr>)}</tbody>
    </table></div> : null}
    {totals?.migrated ? <p className="admin-diff">{copy('Collected:')}{' '}{totals.collectedByAsset.length ? totals.collectedByAsset.map((line, i) =>
      <span key={[line.chainId, line.address, line.decimals].join('|')}>{i ? ' · ' : ''}{assetLabel(line)} {decimalOf(BigInt(line.fee), line.decimals)}</span>) : copy('none')}</p> : null}
    {totals?.migrated && totals.attentionByAsset.length ? <p className="admin-diff" data-tone="warn">{copy('Moved, needs attention:')}{' '}
      {totals.attentionByAsset.map((line, i) => <span key={[line.chainId, line.address, line.decimals].join('|')}>{i ? ' · ' : ''}{assetLabel(line)} {decimalOf(BigInt(line.fee), line.decimals)}</span>)}
      {' — '}{Object.entries(totals.attentionByCode).map(([code, n], i) => <span key={code}>{i ? ' · ' : ''}{ATTENTION_LABELS[code] ? copy(ATTENTION_LABELS[code]) : code} {count(n)}</span>)}</p> : null}
    {totals?.migrated && Object.keys(totals.byOrigin).length ? <p className="admin-diff">{copy('Executions with an accrued or collected fee, by origin:')}{' '}
      {Object.entries(totals.byOrigin).map(([origin, n], i) => <span key={origin}>{i ? ' · ' : ''}{copy(ORIGIN_LABELS[origin] ?? 'Unknown origin')} {count(n ?? 0)}</span>)}</p> : null}
    <p className="admin-diff">{copy('Collected revenue is reported only from collected ledger rows and settled automatic swaps, from the transactions that proved them; amounts that moved but need attention are shown apart. ' +
      'Amounts stay in each token’s own units and are never added across tokens or converted to money here.')}</p>
  </section>;
}
