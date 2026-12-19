// SPDX-License-Identifier: AGPL-3.0-only
import { adminPage } from '../../../admin/page-context';
import { copilotStatus, healthAttention, healthStatus } from '../../../admin/attention';
import { copilotSettingsView } from '../../../admin/copilot-view';
import { healthReport } from '../../../admin/health';
import { ADMIN_NAV, AdminShell, AdminUnavailable } from '../../../components/admin/admin-shell';
import { AttentionList, Kpi, Section, StatusTile, TechnicalDetails } from '../../../components/admin/admin-ui';
import { finopsCopy } from '../../../components/admin/finops-copy';
import { requestLanguage } from '../../../server/request-language';
import type { Language } from '../../../i18n/language';
function Glance({ health, copilot, language }: { health: Awaited<ReturnType<typeof healthReport>> | null; copilot: Awaited<ReturnType<typeof copilotSettingsView>> | null; language: Language }) {
  const { copy, count } = finopsCopy(language);
  const items = health ? healthAttention(health).filter(item => !['attention', 'attention-partial', 'runs'].includes(item.key)) : [];
  const system = health ? healthStatus(health, items) : { tone: 'warn' as const, value: 'Unavailable', detail: 'The health checks could not run' };
  const ai = copilot ? copilotStatus(copilot) : { tone: 'warn' as const, value: 'Unavailable', detail: 'AI settings could not be read', items: [] };
  const runs = health?.runs ?? null, open = runs?.ok ? runs.value.attention.activeRealFunds : null;
  return <Section id="admin-glance" title={copy('Status at a glance')}>
    <div className="admin-tiles">
      <StatusTile label={copy('System health')} tone={system.tone} value={copy(system.value)} href="/admin/health"/>
      <StatusTile label={copy('Active execution incidents')} tone={open === null || open || runs?.ok && runs.value.truncated ? 'warn' : 'ok'}
        value={open === null ? copy('Unavailable') : runs?.ok && runs.value.truncated ? copy('At least {0}', count(open)) : count(open)}
        href="/admin/support?lifecycle=OPEN" detail={copy('Mainnet and unknown environments')}/>
      <StatusTile label={copy('AI Copilot')} tone={ai.tone} value={copy(ai.value)} href="/admin/ai-settings" detail={copilot?.effective.map(e => e.settings ? e.settings.provider + " · " + e.settings.model : null).filter(Boolean).join(" · ") || copy(ai.detail)}/>
    </div>
    {items.length || ai.items.length ? <TechnicalDetails summary={copy('Service and AI checks')}>
      <AttentionList items={[...items, ...ai.items]} allClear={copy('No service warnings.')}/>
    </TechnicalDetails> : null}
  </Section>;
}

import { copilotAnalytics } from '../../../admin/analytics/copilot';

export default async function SystemPage() {
  const page = await adminPage();
  if (!page.ok) return <AdminUnavailable code={page.code}/>;
  const [{ language }, health, copilot, usage] = await Promise.all([requestLanguage(),
    healthReport(process.env, page.host, page.now).catch(() => null),
    copilotSettingsView(process.env, page.host).catch(() => null),
    copilotAnalytics(page.host, { days: '7', mode: 'live' }, page.now).catch(() => null)]);
  const { copy, count } = finopsCopy(language);
  return <AdminShell active="system" context={page.context} title="System">
    <Glance health={health} copilot={copilot} language={language}/>
    <div className="admin-grid admin-grid-2">
      {([['Operations', ['health','support','studio','workflows','automations']], ['AI Copilot',['ai-settings','ai-analytics','ai-learning']],
        ['Access',['access']], ['Closed campaigns',['flight']]] as const).map(([label, ids]) =>
        <section className="admin-card admin-directory" key={label}><h2>{copy(label)}</h2>
          {ids.map(id => {
            const item = ADMIN_NAV.find(entry => entry.id === id)!;
            return <a key={id} href={item.href}>{copy(item.label)}<small>{copy(item.hint)}</small></a>;
          })}
        </section>)}
    </div>
    <div className="admin-kpis">
      <Kpi label={copy('API readiness')} value={health?.api.readiness?.ok ? health.api.readiness.value.latencyMs + ' ms' : copy('Unavailable')}/>
      <Kpi label={copy('Queue ready')} value={health?.queue.ok ? count(health.queue.value.ready) : copy('Unavailable')}/>
      <Kpi label={copy('Worker completions · 24h')} value={health?.queue.ok ? count(health.queue.value.done24h) : copy('Unavailable')}/>
      <Kpi label={copy('Dead jobs · 24h')} value={health?.queue.ok ? count(health.queue.value.dead24h) : copy('Unavailable')}/>
    </div>
    <Section id="copilot-usage" title={copy('AI Analytics')} description={copy('Live model · 7 days · UTC')}>
      {usage ? <div className="admin-kpis">
        <Kpi label={copy('Model requests')} value={count(usage.interpretations)}/>
        <Kpi label={copy('Input tokens')} value={count(usage.inputTokens)}/>
        <Kpi label={copy('Output tokens')} value={count(usage.outputTokens)}/>
        <Kpi label={copy('Estimated cost')} value={usage.estimatedCostUsd === null ? copy('Unavailable') : '$' + usage.estimatedCostUsd.toFixed(5)}
          note={usage.unpricedRequests || usage.unreportedRequests ? copy('Partial') : undefined}/>
      </div> : copy('Unavailable')}
    </Section>
  </AdminShell>;
}
