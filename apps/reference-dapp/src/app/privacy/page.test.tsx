// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { siteLanguage } from '../../components/site/site-language';
import PrivacyPage, { generateMetadata as privacyMetadata } from './page';
import { KEPT_DAYS } from '../../scheduled-payments/pg-store';
import { RAMP_KEPT_DAYS } from '../../ramp/operation';
import TermsPage, { generateMetadata as termsMetadata } from '../terms/page';

vi.mock('../../components/site/site-language', () => ({ siteLanguage: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { vi.unstubAllEnvs(); });

describe('Flight legal pages use the saved language and factual approved content', () => {
  it('renders one language per response, with the same compact menu and links between legal pages', async () => {
    for (const language of ['EN', 'PT'] as const) {
      vi.mocked(siteLanguage).mockResolvedValue(language);
      const privacy = renderToStaticMarkup(await PrivacyPage()), terms = renderToStaticMarkup(await TermsPage());
      for (const html of [privacy, terms]) {
        expect(html).toContain(`lang="${language === 'PT' ? 'pt-BR' : 'en'}"`);
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('···');
        expect(html).not.toContain('Legal operator identity to be confirmed');
        expect(html).not.toContain('For public launch');
      }
      expect(privacy).toContain('href="/terms"'); expect(terms).toContain('href="/privacy"');
      if (language === 'PT') {
        expect(privacy).toContain('Quem cuida dos seus dados'); expect(privacy).not.toContain('Who handles your data');
        expect(terms).toContain('Quem somos e aceite'); expect(terms).not.toContain('Who we are and acceptance');
      } else {
        expect(privacy).toContain('Who handles your data'); expect(privacy).not.toContain('Quem cuida dos seus dados');
        expect(terms).toContain('Who we are and acceptance'); expect(terms).not.toContain('Quem somos e aceite');
      }
      expect((await privacyMetadata()).alternates?.canonical).toBe('https://flofi.xyz/privacy');
      expect((await termsMetadata()).alternates?.canonical).toBe('https://flofi.xyz/terms');
    }
  });
  it('keeps all sixteen approved Terms clauses and corrects the unsupported per-route maximum promise', async () => {
    vi.mocked(siteLanguage).mockResolvedValue('EN');
    const html = renderToStaticMarkup(await TermsPage());
    expect(html.match(/id="terms-\d+"/g)).toHaveLength(16);
    expect(html).toContain('Version of January 1, 2027');
    // BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001: the fee as the policy states it, and never that there is none.
    expect(html).toContain('FloFi charges a fee of 0.80% of the eligible amount'); expect(html).not.toMatch(/charges no fee/i);
    vi.mocked(siteLanguage).mockResolvedValue('PT');
    const pt = renderToStaticMarkup(await TermsPage());
    expect(pt).toContain('Versão de 1º de janeiro de 2027'); expect(pt).toContain('uma taxa de 0,80% do valor elegível'); expect(pt).not.toMatch(/não cobra taxa/i);
    expect(html).toContain('FloFi does not execute anything on its own');
    expect(html).toContain('Only routes and contracts approved by FloFi can be used');
    expect(html).toContain('Brazilian Consumer Defense Code');
    expect(html).toContain('flofi.xyz@gmail.com');
    expect(html).not.toContain('each route has a maximum value');
  });
  it('retains the previous service-specific privacy information and describes actual retention, cookies and invite storage', async () => {
    vi.mocked(siteLanguage).mockResolvedValue('EN');
    const html = renderToStaticMarkup(await PrivacyPage());
    for (const text of ['Resend', 'Privy', 'one day', 'two hours', '90 days', '13 months', 'Global improvements', 'consent',
      'up to 12 hours', 'Invite codes are stored with their issuer and use state', 'Email access links and their six-digit codes']) expect(html).toContain(text);
    expect(html).not.toContain('Access logs are kept for 6 months');
    expect(html).not.toContain('opened emails');
    expect(html).not.toContain('Invite codes and access links are stored only as hashes');
    expect(html).not.toContain('your session (30 days)');
  });
  // BUILD-FLOFI-UNIVERSAL-ONRAMP-001
  it('says, where a deployment has it, who takes the payment of a purchase with money, what FloFi keeps of it and for how long', async () => {
    for (const [language, texts] of [['EN', ['Buying crypto with money', 'FloFi never receives your documents, your bank details or your money', `erased ${RAMP_KEPT_DAYS} days after the last change of the purchase`]],
      ['PT', ['Compra de cripto com dinheiro', 'A FloFi nunca recebe seus documentos, seus dados bancários nem seu dinheiro', `apagados ${RAMP_KEPT_DAYS} dias depois da última mudança da compra`]]] as const) {
      vi.mocked(siteLanguage).mockResolvedValue(language); expect(renderToStaticMarkup(await PrivacyPage())).not.toContain('MoonPay');
      // Also while it is turned off again: what was kept is still there.
      vi.stubEnv('FLOFI_RAMP_PRIVY_MOONPAY', 'disabled'); const html = renderToStaticMarkup(await PrivacyPage()); for (const text of texts) expect(html).toContain(text); vi.unstubAllEnvs();
    }
  });
  it('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P05): says that payments signed in advance are kept encrypted, and the plan until its deposits are back and for the period the code keeps', async () => {
    for (const [language, texts] of [['EN', ['Scheduled payments on Solana', 'keeps those signed payments encrypted until each one is due', `until its deposits are recovered and for ${KEPT_DAYS} days after that`]],
      ['PT', ['Pagamentos agendados na Solana', 'guarda esses pagamentos assinados criptografados', `enquanto os depósitos dele não forem recuperados e por mais ${KEPT_DAYS} dias`]]] as const) {
      vi.mocked(siteLanguage).mockResolvedValue(language);
      const html = renderToStaticMarkup(await PrivacyPage());
      for (const text of texts) expect(html).toContain(text);
    }
  });
  it('BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001: explains operator support access and its audit, as proposals under legal review, without a certification claim', async () => {
    for (const [language, texts] of [['EN', ['Support, operator access and audit', 'keyed fingerprint (never the address)', 'under legal review',
      'not enforced automatically yet', 'cannot sign or submit transactions for you', 'flofi.xyz@gmail.com']],
    ['PT', ['Suporte, acesso de operadores e auditoria', 'nunca o endereço', 'em revisão jurídica', 'ainda não são aplicados automaticamente']]] as const) {
      vi.mocked(siteLanguage).mockResolvedValue(language);
      const html = renderToStaticMarkup(await PrivacyPage());
      for (const text of texts) expect(html).toContain(text);
      expect(html).not.toMatch(/LGPD[- ]certified|GDPR[- ]certified|certificad[oa] (pela )?LGPD|fully compliant/i);
    }
  });
});
