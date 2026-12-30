// SPDX-License-Identifier: AGPL-3.0-only
import type { AdminHost } from '../../admin/host';
import { acquisitionReport } from '../../admin/analytics/posthog';
import { teamAccounts } from '../../admin/analytics/users';
import { ingestion } from '../../server/product-analytics';
import type { AnalyticsRange } from '../../admin/analytics/workflows';
import type { Language } from '../../i18n/language';
import { finopsCopy } from './finops-copy';
import { pct } from './charts';

export async function Acquisition({ host, range, users, language }: {
  host: AdminHost; range: AnalyticsRange; users: boolean; language: Language
}) {
  const { copy, count } = finopsCopy(language);
  const title = copy('First-touch acquisition');
  // Without PostHog there is no report to hide: it is said to be unavailable below.
  const team = ingestion(process.env) ? await teamAccounts(host,process.env) : [];
  if (!team) return <section className="admin-card" role="status"><h2>{title}</h2><p>{copy('Hidden until the team exclusions can be read.')}</p></section>;
  const report = await acquisitionReport(host.tenantId,range,team);
  if (!report) return <section className="admin-card" role="status"><h2>{title}</h2>
    <p>{copy('PostHog unavailable. Wallets, workflows and revenue use the FloFi database independently.')}</p>
  </section>;
  const labels = ['Visited','Connected','Simulated','Authorized','Submitted','Completed'].map(label => copy(label));
  const totals = labels.map((_,i) => report.rows.reduce((n,row) => n + row.counts[i]!,0));
  const drops = totals.slice(1).map((n,i) => totals[i]! - n);
  const largest = Math.max(...drops), index = drops.indexOf(largest);
  return <>
    <div className="admin-diff" role="status">PostHog · {copy('Consenting people only · ordered within the selected period')} · {copy('Visit sources are reported by the browser')} ·
      {' '}{report.stale && <strong>{copy('Stale data')} · </strong>}{copy('Last refresh')} {new Date(report.refreshed).toISOString()}</div>
    {!report.rows.length ? <section className="admin-card"><h2>{title}</h2>{copy('No eligible visits in this period.')}</section> :
      <div className={users ? 'admin-grid' : 'admin-grid admin-grid-2'}>
        {!users && <section className="admin-card"><h2>{copy('From visit to completion')}</h2>
          {labels.map((label,i) => <div className="admin-stage" key={label}>
            {label}<progress max={totals[0]} value={totals[i]} aria-label={label}/><span>{count(totals[i]!)}</span>
          </div>)}
          {largest > 0 && <p>{copy('Largest drop')} · {labels[index]} → {labels[index+1]} · {count(largest)}</p>}
        </section>}
        <section className="admin-card"><h2>{title}</h2>
          <div className="admin-table-wrap"><table className="admin-table">
            <thead><tr>{[copy('Source'),labels[0],...(users ? [labels[1]] : []),labels[5],...(users ? [copy('Conversion')] : [])]
              .map((label,i) => <th key={label} className={i ? 'num' : ''}>{label}</th>)}</tr></thead>
            <tbody>{[...report.rows,{source:'Total',counts:totals}].map(({source,counts}) =>
              <tr key={source}><th scope="row">{copy(source)}</th><td className="num">{count(counts[0]!)}</td>
                {users && <td className="num">{count(counts[1]!)}</td>}<td className="num">{count(counts[5]!)}</td>
                {users && <td className="num">{pct(counts[0] ? counts[5]!/counts[0] : null)}</td>}</tr>)}</tbody>
          </table></div>
          <p>{copy('Other also holds older visits whose source was not recorded.')}</p>
          <a href={report.link} rel="noreferrer">{copy('Investigate in PostHog')} ↗</a>
        </section>
      </div>}
  </>;
}
