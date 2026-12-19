// SPDX-License-Identifier: AGPL-3.0-only
import { ENVIRONMENT_LABELS, type AnalyticsEnvironment } from '../../admin/analytics/networks';
import type { AnalyticsRange } from '../../admin/analytics/workflows';
import { addDays, finopsPeriod, isoDay } from '../../admin/finops/economics';
import { readFinopsReport } from '../../admin/finops/report';
import type { AdminHost } from '../../admin/host';
import { NETWORKS, networkIdentity } from '../../domain/network-registry';
import { decimalOf } from '../../engine/workflow-bindings';
import type { Language } from '../../i18n/language';
import { platformFeeActivation } from '../../platform-fee/activation';
import { feeAuthorizationsActive } from '../../platform-fee/authorization';
import { INTEGRATED_FEE_NETWORKS } from '../../platform-fee/integrated-leg';
import { loadFeeTotals, type FeeTotals } from '../../platform-fee/ledger';
import { PLATFORM_FEE_PERCENT_LABEL, PLATFORM_FEE_PERCENT_LABEL_PT } from '../../platform-fee/policy';
import { Kpi, Section } from './admin-ui';
import { finopsCopy } from './finops-copy';
import { Amount } from './finops-views';
import { assetLabel, ORIGIN_LABELS, PlatformFees } from './platform-fees';

type Props = { host: AdminHost; range: AnalyticsRange; environment: AnalyticsEnvironment; language: Language };
const ledgerEnvironment = { MAINNET: 'MAINNET', TESTNET: 'PUBLIC_TESTNET', MOCKED: 'MOCKED' } as const;

async function readFees({ host, range, environment }: Props) {
  return host.db.transaction(async tx => {
    await tx.query("SET LOCAL statement_timeout = '4000'");
    return loadFeeTotals(tx, host.tenantId, range, ledgerEnvironment[environment]);
  }).catch(() => null);
}

type Asset = FeeTotals['collectedByAsset'][number];
const exact = (line: Asset) => decimalOf(BigInt(line.fee), line.decimals);
function Received({ totals, language }: { totals: FeeTotals | null; language: Language }) {
  const { copy, count } = finopsCopy(language);
  const pt = language === 'PT';
  const lines = totals?.migrated ? totals.collectedByAsset : null;
  const first = lines?.[0], more = lines?.slice(1) ?? [];
  return <Kpi label={pt ? 'Taxas recebidas' : 'Fees received'}
    value={first ? exact(first) : lines ? copy('none') : copy('Unavailable')}
    note={first ? assetLabel(first) + (more.length === 1 && more[0] ? ' · ' + exact(more[0]) + ' ' + assetLabel(more[0])
      : more.length > 1 ? (pt ? ' · outros ativos ' : ' · other assets ') + count(more.length) : '') : undefined}/>;
}

export async function FeeKpi(props: Props) {
  return <Received totals={await readFees(props)} language={props.language}/>;
}

export async function Revenue(props: Props & { now: Date }) {
  const { host, range, environment, language, now } = props;
  const { copy, count } = finopsCopy(language);
  const pt = language === 'PT';
  // FinOps records whole UTC days. Select the same calendar days as the range control and state their bounds.
  const last = isoDay(new Date(Math.min(range.to.getTime() - 1, now.getTime())));
  const days = { '24h': 1, '7d': 7, '30d': 30 };
  const from = range.preset === 'custom' ? isoDay(range.from) : addDays(last, 1 - days[range.preset]);
  const filter = finopsPeriod(now, { range: 'custom', from, to: last });
  const [totals, costs, authorized] = await Promise.all([
    readFees(props),
    filter.valid ? readFinopsReport(host, filter.period, now).then(report => report.metrics.overall, () => null) : null,
    feeAuthorizationsActive(host.db).catch(() => false),
  ]);
  const activation = platformFeeActivation(process.env, now.getTime());
  const available = totals?.migrated;
  const assets = totals?.collectedByAsset ?? [];
  const origins = totals?.collectedByOriginAsset ?? [];
  // Bitcoin has a presentation identity outside the catalog authoring grammar.
  const networks = [...NETWORKS, networkIdentity('bitcoin')!].filter(n => n.environment === 'MAINNET');
  const stamp = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ');
  return <>
    <div className="admin-kpis">
      <Received totals={totals} language={language}/>
      <Kpi label={pt ? 'Workflows cobrados' : 'Charged workflow runs'} value={available ? count(totals.byState.COLLECTED ?? 0) : copy('Unavailable')}/>
      <Kpi label={pt ? 'Taxa por workflow' : 'Fee per workflow'} value={pt ? PLATFORM_FEE_PERCENT_LABEL_PT : PLATFORM_FEE_PERCENT_LABEL}
        note={pt ? 'Sobre o capital próprio elegível' : 'On independently introduced eligible principal'}/>
    </div>
    <Section id="fee-collections" title={pt ? 'Taxas recebidas por rede e ativo' : 'Fees received by network and asset'}
      description={pt ? 'Por data de conclusão do workflow, na moeda da cobrança.' : 'By workflow completion date, in the asset collected.'}>
      {!available ? <p role="status">{copy('Unavailable')}</p> : !assets.length ? <p>{pt ? 'Nenhuma cobrança confirmada no período.' : 'No confirmed collections in this period.'}</p>
        : <div className="admin-table-wrap"><table className="admin-table">
          <thead><tr><th scope="col">{copy('Asset')}</th><th scope="col">{pt ? 'Canal' : 'Channel'}</th><th scope="col" className="num">{copy('Collected')}</th></tr></thead>
          <tbody>{origins.map(line => <tr key={[line.origin, line.chainId, line.address, line.decimals].join('|')}>
            <th scope="row">{assetLabel(line)}</th><td>{copy(ORIGIN_LABELS[line.origin] ?? 'Unknown origin')}</td>
            <td className="num admin-mono">{exact(line)}</td></tr>)}</tbody>
          <tfoot>{assets.map(line => <tr key={[line.chainId, line.address, line.decimals].join('|')}>
            <th scope="row" colSpan={2}>Total · {assetLabel(line)}</th><td className="num admin-mono">{exact(line)}</td></tr>)}</tfoot>
        </table></div>}
    </Section>
    <PlatformFees totals={totals} activation={activation} period={stamp(range.from) + ' – ' + stamp(range.to) + ' UTC'}
      environment={copy(ENVIRONMENT_LABELS[environment])} language={language}/>
    <Section id="fee-coverage" title={pt ? 'Cobertura da política' : 'Policy coverage'}>
      <p>{pt ? 'Redes elegíveis para cobrança integrada' : 'Networks eligible for integrated collection'} · {networks.filter(n => INTEGRATED_FEE_NETWORKS[n.chain]).map(n => n.name).join(', ')}</p>
      <p>{pt ? 'Sem cobrança integrada' : 'Outside integrated collection'} · {networks.filter(n => !INTEGRATED_FEE_NETWORKS[n.chain]).map(n => n.name).join(', ')}</p>
      {!authorized ? <p className="admin-alert" data-tone="warn">{pt ? 'Não foi possível confirmar a tabela de autorizações.' : 'Fee authorization schema could not be verified.'}</p> : null}
      <p className="admin-diff">{pt ? 'A configuração local não comprova a ativação na API. A cobrança exige autorização e prova de transferência. Grupos com várias transações não são elegíveis. Cada execução conta uma vez, mesmo com vários ativos.'
        : 'Local settings cannot verify API activation. Collection requires authorization and transfer proof. Multi-transaction groups are ineligible. A run counts once even with several fee assets.'}</p>
    </Section>
    <Section id="recorded-costs" title={copy('Recorded expenses')} description={(pt ? 'Dias de calendário · todos os ambientes' : 'Calendar days · all environments') + ' · ' + from + ' – ' + last + ' UTC'}
      actions={<a className="admin-button" href={filter.valid ? `/admin/finops?range=custom&from=${from}&to=${last}` : '/admin/finops'}>{copy('Open FinOps')}</a>}>
      {costs ? <p><Amount value={costs.amount} language={language}/> · {copy(costs.quality)}</p> : <p role="status">{copy('Financial data unavailable.')}</p>}
      {costs?.quality === 'PARTIAL' ? <p className="admin-alert" data-tone="warn">{pt ? 'Cobertura parcial. O total exclui custos sem registro.' : 'Partial coverage. Unrecorded costs are excluded.'}</p> : null}
    </Section>
  </>;
}
