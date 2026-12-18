// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import type { AdminContext } from '../../admin/guard';
import { requestLanguage } from '../../server/request-language';
import { AdminBrand } from './admin-brand';
import { AdminSignOut } from './admin-sign-out';
import { finopsCopy } from './finops-copy';

export const ADMIN_NAV_GROUPS = [
  { id: 'overview', label: 'Overview', items: [
    { id: 'overview', href: '/admin', label: 'Overview', hint: 'Activity and outcomes at a glance' },
  ] },
  { id: 'users', label: 'Users', items: [
    { id: 'users', href: '/admin/users', label: 'Users', hint: 'Users' },
  ] },
  { id: 'workflows', label: 'Workflows', items: [
    { id: 'workflows', href: '/admin/workflows', label: 'Workflows', hint: 'Executions and what needs attention' },
    { id: 'automations', href: '/admin/automations', label: 'Automations', hint: 'Rules, proposals and delegated runs' },
  ] },
  { id: 'revenue', label: 'Revenue', items: [
    { id: 'revenue', href: '/admin/revenue', label: 'Revenue', hint: 'Revenue' },
    { id: 'finops', href: '/admin/finops', label: 'FinOps & Unit Economics', hint: 'Infrastructure costs and unit economics' },
  ] },
  { id: 'system', label: 'System', items: [
    { id: 'system', href: '/admin/system', label: 'System', hint: 'System' },
    { id: 'health', href: '/admin/health', label: 'System Health', hint: 'Services, queues and incidents' },
    { id: 'support', href: '/admin/support', label: 'Support & Recovery', hint: 'Incidents, diagnostics and safe recovery' },
    { id: 'studio', href: '/admin/studio', label: 'Studio certification', hint: 'Review integration evidence and publications' },
    { id: 'ai-settings', href: '/admin/ai-settings', label: 'AI Settings', hint: 'Provider, model and channel settings' },
    { id: 'ai-analytics', href: '/admin/ai-analytics', label: 'AI Analytics', hint: 'Requests, tokens and estimated cost' },
    { id: 'ai-learning', href: '/admin/ai-learning', label: 'AI Learning', hint: 'Shared glossary and feedback' },
    { id: 'access', href: '/admin/access', label: 'Access & audit', hint: 'Your session and the audit trail' },
    { id: 'flight', href: '/admin/flight', label: 'Flight FloFi', hint: 'Registrations, boarding and emails' },
  ] },
] as const;
type NavItem = (typeof ADMIN_NAV_GROUPS)[number]['items'][number];
export const ADMIN_NAV: readonly NavItem[] = ADMIN_NAV_GROUPS.flatMap(group => group.items as readonly NavItem[]);
export type AdminNavId = NavItem['id'];
const short = (account: string) => `${account.slice(0, 6)}…${account.slice(-4)}`;
const groupOf = (id: AdminNavId) => ADMIN_NAV_GROUPS.find(group => (group.items as readonly NavItem[]).some(item => item.id === id))!;

export async function AdminShell({ active, context, title, description, actions, children }: { active: AdminNavId; context: AdminContext; title: string;
  description?: string; actions?: ReactNode; children: ReactNode }) {
  const { language } = await requestLanguage();
  const { copy } = finopsCopy(language);
  const operator = context.principal.role === 'OPERATOR';
  const groups = <div className="admin-nav-groups">
    <ul>{ADMIN_NAV_GROUPS.map(({ id, items: [item] }, index) => <li key={id}>
      <a href={item.href} aria-current={groupOf(active).id === id ? 'page' : undefined}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
          <path d={['M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
            'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 21v-2a7 5 0 0 1 14 0v2M17 5a4 4 0 0 1 0 7M18 15q4 1 4 6',
            'M3 3h7v7H3z M14 14h7v7h-7z M6 10v7h8M10 6h7v8',
            'M3 20h18M5 16v-4M12 16V4M19 16V8',
            'M3 6h6m4 0h8M3 18h11m4 0h3M3 12h1m4 0h13M9 4h4v4H9zM4 10h4v4H4zM14 16h4v4h-4z'][index]}/>
        </svg>{copy(item.label)}
      </a></li>)}</ul>
  </div>;
  return <div className="admin-layout">
    <a className="admin-skip" href="#admin-content">{copy('Skip to content')}</a>
    <nav className="admin-nav" aria-label="Admin">
      <a href="/admin" className="admin-brand-link" aria-label={copy('FloFi Admin home')}><AdminBrand/></a>
      <div className="admin-nav-desktop">{groups}</div>
      <details className="admin-nav-mobile">
        <summary>{copy('Admin navigation')} <span>{copy(ADMIN_NAV.find(item => item.id === active)!.label)}</span></summary>
        {groups}
      </details>
      <div className="admin-nav-foot">
        <div className="admin-account">
          <code title={context.principal.account}>{short(context.principal.account)}</code>
          <span className="admin-badge" data-tone={operator ? 'info' : undefined} title={copy(operator ? 'Can change settings' : 'Read only')}>{context.principal.role}</span>
        </div>
        <AdminSignOut csrf={context.csrf} language={language}/>
      </div>
    </nav>
    <main className="admin-main" id="admin-content" tabIndex={-1}>
      <header className="admin-header">
        <div className="admin-header-text">
          {groupOf(active).id !== active && <a href={groupOf(active).items[0].href}>{copy(groupOf(active).label)}</a>}
          <h1>{copy(title)}</h1>
          {description ? <p>{description}</p> : null}
        </div>
        {actions ? <div className="admin-header-actions">{actions}</div> : null}
      </header>
      {children}
    </main>
  </div>;
}

const UNAVAILABLE: Record<string, string> = {
  ADMIN_STORE_NOT_CONFIGURED: 'This deployment has no PostgreSQL admin connection (DATABASE_ADMIN_URL), so the console cannot authenticate anyone.',
  ADMIN_SCHEMA_NOT_CURRENT: 'The database schema does not match this build. Check the deployment’s supported migration history.',
  ADMIN_STORE_UNAVAILABLE: 'The admin store is unreachable right now.',
};
export function AdminUnavailable({ code }: { code: string }) {
  return <div className="admin-sign-in"><div className="admin-card"><h2>Admin console unavailable</h2>
    <p>{UNAVAILABLE[code] ?? 'The console cannot serve requests right now.'}</p><p className="admin-diff"><code>{code}</code></p></div></div>;
}
