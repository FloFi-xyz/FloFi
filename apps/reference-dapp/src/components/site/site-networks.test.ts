// SPDX-License-Identifier: AGPL-3.0-only
// Build 12 — Bitcoin on the site's network listings, as implemented: the Cross-chain Router's destination-only network (native BTC received,
// nothing signed, swapped, transferred or sent on Bitcoin), with its existing reviewed mark.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isUniversalAccountSource, UNIVERSAL_NETWORKS, whereAvalanche, AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';
import { BITCOIN_MARK, networkIdentity } from '../../domain/network-registry';
import { docPage } from './docs-content';
import { SITE_COPY, SITE_NETWORKS } from './site-copy';

const languages = ['EN', 'PT'] as const;

describe('Avalanche on the site', () => {
  it('is named, with its mark and only what it does, in the build that registers it and in no other', () => {
    const named = SITE_NETWORKS.filter(network => network.name === 'Avalanche'), rows = (['EN', 'PT'] as const).map(language => SITE_COPY[language].how.tableRows.filter(([name]) => name === 'Avalanche'));
    expect(named.map(({ mark }) => mark)).toEqual(whereAvalanche(networkIdentity('avalanche')?.mark)); for (const { mark } of named) expect(existsSync(new URL(`../../../public${mark}`, import.meta.url))).toBe(true);
    for (const language of ['EN', 'PT'] as const) expect(JSON.stringify(docPage(language, 'supported-networks')!.sections).includes('"Avalanche C-Chain"')).toBe(AVALANCHE_REGISTERED);
    expect(rows).toEqual([[...whereAvalanche(['Avalanche', 'Uniswap', 'Receive USDC only', 'Yes', 'Aave', '—'])], [...whereAvalanche(['Avalanche', 'Uniswap', 'Só receber USDC', 'Sim', 'Aave', '—'])]]);
    for (const language of ['EN', 'PT'] as const) { const said = JSON.stringify(SITE_COPY[language]); expect(/not active yet|ainda não foi ativada/.test(said)).toBe(!AVALANCHE_REGISTERED); }
  });
});

describe('Bitcoin on the site', () => {
  it('is in the landing\'s network logos with its existing mark, and the only network named receive-only', () => {
    expect(SITE_NETWORKS.map(network => network.name)).toEqual(['Ethereum', 'Base', 'Arbitrum', 'Robinhood Chain', ...whereAvalanche('Avalanche'), 'Solana', 'Bitcoin']);
    const bitcoin = SITE_NETWORKS.find(network => network.name === 'Bitcoin')!;
    expect(bitcoin).toMatchObject({ mark: BITCOIN_MARK, href: 'https://bitcoin.org/', glyph: false, receiveOnly: true });
    expect(existsSync(new URL(`../../../public${bitcoin.mark}`, import.meta.url))).toBe(true);
    expect(SITE_NETWORKS.filter(network => network.receiveOnly).map(network => network.name)).toEqual(['Bitcoin']);
    // The code agrees: Bitcoin is the router's one network that never funds an account-wallet route. Its Relay-only bridges (BUILD-BITCOIN-CROSSCHAIN-004)
    // are off unless the deployment enables them, so the public copy still claims receiving only.
    expect(Object.values(UNIVERSAL_NETWORKS).filter(network => !isUniversalAccountSource(network.key) && network.key !== 'avalanche').map(network => network.key)).toEqual(['bitcoin']);
    expect(SITE_COPY.EN.home.networksLabel).toBe(`On ${SITE_NETWORKS.length} networks`);
    expect(SITE_COPY.PT.home.networksLabel).toBe(`Em ${SITE_NETWORKS.length} redes`);
  });
  it('claims only receiving native BTC: no swap, transfer, lending or liquidity on Bitcoin', () => {
    for (const language of languages) {
      const { how, faq } = SITE_COPY[language];
      const row = how.tableRows.find(([network]) => network === 'Bitcoin')!;
      expect(row.slice(1).filter(cell => cell !== '—'), language).toHaveLength(1);
      expect(row[2]).toMatch(language === 'EN' ? /^Receive native BTC only$/ : /^Só receber BTC nativo$/);
      expect(faq.groups.flatMap(group => group.items).find(([id]) => id === 'networks')![2]).toMatch(language === 'EN' ? /Bitcoin as a destination/ : /Bitcoin como destino/);
    }
  });
  it('has a Bitcoin row in the Docs network overview, in both languages, that says it is destination only', () => {
    for (const language of languages) {
      const table = docPage(language, 'supported-networks')!.sections.find(section => section.id === 'network-overview')!.blocks.find(block => block.kind === 'table');
      if (table?.kind !== 'table') throw new Error('network overview table missing');
      const row = table.rows.find(([name]) => name![0] === 'Bitcoin')!;
      // BUILD-BITCOIN-WALLET-003: Bitcoin stays destination-only for routes; native BTC sends between Bitcoin addresses are owner-signed in the connected wallet.
      expect(String(row[1]![0]), language).toMatch(language === 'EN' ? /^Destination only: .*signed in UniSat, Xverse or Leather.*no Bitcoin swap and no BTC-origin route\.$/
        : /^Somente destino: .*assinado na UniSat, na Xverse ou na Leather.*sem swap em Bitcoin e sem rota com origem em BTC\.$/);
    }
  });
  it('BUILD-BITCOIN-WALLET-003: names native BTC sending only when the deployment offers it, and never a BTC-origin route', async () => {
    const { bitcoinSendingPublic } = await import('../../server/bitcoin-wallet/availability');
    const { capabilityRows } = await import('./site-copy');
    expect(bitcoinSendingPublic({})).toBe(false);
    expect(bitcoinSendingPublic({ GRYLOO_BITCOIN_TRANSFER: 'live' })).toBe(false);
    expect(bitcoinSendingPublic({ GRYLOO_BITCOIN_TRANSFER: 'live', GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' })).toBe(true);
    expect(capabilityRows('EN', false).find(([name]) => name === 'Bitcoin')).toEqual(['Bitcoin', '—', 'Receive native BTC only', '—', '—', '—']);
    expect(capabilityRows('EN', true).find(([name]) => name === 'Bitcoin')).toEqual(['Bitcoin', '—', 'Receive native BTC only', 'Native BTC', '—', '—']);
    expect(capabilityRows('PT', true).find(([name]) => name === 'Bitcoin')).toEqual(['Bitcoin', '—', 'Só receber BTC nativo', 'BTC nativo', '—', '—']);
    expect(capabilityRows('EN', true).filter(([name]) => name !== 'Bitcoin')).toEqual(capabilityRows('EN', false).filter(([name]) => name !== 'Bitcoin'));
  });
});
