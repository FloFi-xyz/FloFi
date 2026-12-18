// SPDX-License-Identifier: AGPL-3.0-only
import { Suspense } from 'react';
import { adminPage } from '../../admin/page-context';
import { loadExecutionAttention } from '../../admin/support/lifecycle';
import { analyticsRange, environmentOfFilter, type AnalyticsRange } from '../../admin/analytics/workflows';
import { param, workflowView, withParams, type AnalyticsParams } from '../../admin/analytics/view';
import { channelPeriod, loadChannelCounts } from '../../admin/analytics/channels';
import { loadUserMetrics } from '../../admin/analytics/users';
import { requestLanguage } from '../../server/request-language';
import { AdminShell, AdminUnavailable } from './admin-shell';
import { AnalyticsFilters } from './analytics-filters';
import { ChannelCounts } from './channel-counts';
import { ExecutionAnalytics } from './execution-analytics';
import { DataNotes } from './data-notes';
import { Kpi } from './admin-ui';
import { pct } from './charts';
import { finopsCopy } from './finops-copy';
import { FeeKpi, Revenue } from './revenue';
import { Acquisition } from './acquisition';

export type Search = Promise<Record<string, string | string[] | undefined>>;

export async function Business({ section, searchParams }: { section: 'overview'|'users'|'revenue'; searchParams: Search }) {
  const page = await adminPage();
  if (!page.ok) return <AdminUnavailable code={page.code}/>;
  const { host, now } = page;
  const search = await searchParams;
  const { language } = await requestLanguage();
  const { copy, count } = finopsCopy(language);
  const params: AnalyticsParams = Object.fromEntries((['range','from','to','env','action','outcome','channels'] as const).flatMap(key => {
    const value = param(search[key]); return value ? [[key, value]] : []; }));
  const environment = environmentOfFilter(params.env) ?? 'MAINNET';
  const legacy = params.channels && (section === 'users' || !params.range) ? channelPeriod(params.channels, now) : null;
  const range: AnalyticsRange = legacy && legacy.id !== 'all' ? { ...legacy, preset: legacy.id === '7d' ? '7d' : legacy.id === '30d' ? '30d' : 'custom',
    bucket: 'day' } : analyticsRange(params, now);
  const period = legacy ?? { ...range, id:'range' as const };
  const overview = section === 'overview', users = section === 'users';
  const base = overview ? '/admin' : '/admin/' + section;
  const attention = overview ? loadExecutionAttention(host.db, host.tenantId, now, true).catch(() => null) : Promise.resolve(null);
  const [view, metrics, channels, incidents] = await Promise.all([
    overview ? workflowView(host, { ...params, env: environment }, now, attention, range) : null,
    users || (overview && environment === 'MAINNET') ? loadUserMetrics(host, range).catch(() => null) : null,
    users ? loadChannelCounts(host, { period }) : null, attention
  ]);
  const a = view?.ok ? view.analytics : null;
  const value = (n: number | null | undefined) => n == null ? copy('Unavailable') : count(n);
  const wallets = metrics?.activeWallets;
  const open = incidents?.counts.activeRealFunds;
  const props = { host, range, environment, language, now };
  return <AdminShell active={section} context={page.context} title={overview ? 'Overview' : users ? 'Users' : 'Revenue'}>
    <AnalyticsFilters language={language} base={base} params={params} range={range} environment={environment} executedByEnvironment={a?.executedByEnvironment} defaulted={false}/>
    {users && legacy?.id === 'all' && <p role="status">{copy('Legacy all-time range applies only to channel counts.')}</p>}
    {overview && (open == null || open > 0 || incidents?.truncated) && <div role="status" className="admin-alert" data-tone="warn">
      <strong>{open == null ? copy('Incident count unavailable') : copy('{0} executions require attention', (incidents?.truncated ? '≥ ' : '') + count(open))}</strong>
      {' · '}{copy('All dates · Mainnet and unknown environments')} · <a href="/admin/support?lifecycle=OPEN">{copy('View executions')}</a>
    </div>}
    {section === 'revenue' ? <Revenue {...props}/> : <>
      <div className="admin-kpis admin-business">
        {environment === 'MAINNET' && <div className="admin-kpi">
          <span>{copy('Active wallets')}</span><strong>{value(wallets)} <small>/ 100</small></strong>
          {wallets != null && <progress aria-label={copy('Active wallets')} value={Math.min(100,wallets)} max="100"/>}
          <small>{copy('Goal by 31 Dec 2026 · team excluded')}</small>
        </div>}
        {overview ? <>
          <Kpi label={copy('Completed & reconciled')} value={value(a?.outcomes.COMPLETED)} note={copy('{0} runs executed', value(a?.funnel.executed))}/>
          <Kpi label={copy('Success rate')} value={a ? pct(a.rates.success) : copy('Unavailable')} note={copy('of {0} finished',value(a?.rates.denominator))}/>
          <FeeKpi {...props}/>
        </> : environment === 'MAINNET' && <>
          <Kpi label={copy('Active accounts')} value={value(metrics?.activeAccounts)}/>
          <Kpi label={copy('New active accounts')} value={value(metrics?.newAccounts)} note={copy('First confirmed completion')}/>
          <Kpi label={copy('Returning active accounts')} value={value(metrics?.returningAccounts)} note={copy('Also completed before this period')}/>
        </>}
      </div>
      {environment === 'MAINNET' && <>
        {wallets == null && <p className="admin-alert" data-tone="warn">{copy('Activity unavailable. Check team exclusions and attribution coverage.')}</p>}
        <Suspense fallback={<p role="status">{copy('Loading PostHog…')}</p>}><Acquisition range={range} users={users} language={language} tenant={host.tenantId}/></Suspense>
      </>}
      {users && <>
        <section className="admin-card"><h2>{copy('Current account inventory · all dates')}</h2>
          <div className="admin-kpis">
            {([['FloFi accounts',metrics?.accounts],['Linked wallets',metrics?.wallets],['Multiple wallets',metrics?.multiWalletAccounts],
              ['Privy',metrics?.privy],['External',metrics?.external],['EVM',metrics?.evm],['Solana',metrics?.solana],['Bitcoin',metrics?.bitcoin]] as const)
              .map(([label,n]) => <Kpi key={label} label={copy(label)} value={value(n)}/>)}
          </div>
          <p>{copy('Wallet totals cover verified EVM and Solana links. Activity requires a confirmed Mainnet completion. Account history uses retained links.')}</p>
          {environment === 'MAINNET' && <p>{copy('Completions without owner: {0} · without verified account: {1}',value(metrics?.unattributed),value(metrics?.unlinked))}</p>}
          <a href="/admin/support">{copy('Support & Recovery')}</a> · {copy('Audited operator lookup')}
        </section>
        {channels && <ChannelCounts result={channels} period={period} environment={environment} language={language}/>}
      </>}
      {overview && <>
        <div id="admin-channels" className="admin-header-actions">
          <a className="admin-button" href={withParams('/admin/workflows', params, {})}>{copy('View workflows')}</a>
          <a className="admin-button" href={withParams('/admin/users', params, {}) + '#admin-channels'}>{copy('Completed executions by channel')}</a>
        </div>
        {view?.ok ? <><DataNotes view={view}/><ExecutionAnalytics view={view} language={language} params={params} base={base}/></> :
          <p className="admin-alert" role="alert">{copy('Workflow analytics unavailable.')}</p>}
      </>}
    </>}
  </AdminShell>;
}
