// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { LAYERZERO_V2_EIDS, LAYERZERO_V2_ENDPOINT, NORA_BRS, NORA_BRS_OFT_DEPLOYMENTS, NORA_BRS_OFT_ENFORCED_OPTIONS, NORA_BRS_OFT_PEERS, NORA_BRS_OFT_ROUTES,
  layerZeroOftRefusal, noraBrsOftRoute } from '../src/index.js';

const BASE = 'eip155:8453', ETHEREUM = 'eip155:1', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const BRS = '0x0000006238e3c7797ae71827da303560bae1b125', MINT = 'BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo';
/** Raw values read on chain, 2026-12-18 (`enforcedOptions(eid, 1)` ABI results, Solana PeerConfig bytes 40..62). */
const CHAIN = {
  evmToEvm: '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001600030100110100000000000000000000000000013880' + '0'.repeat(20),
  evmToSolana: '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000002600030100210100000000000000000000000000030d40000000000000000000000000001f1df0' + '0'.repeat(52),
  solanaPeerConfig: '16000000' + '000301001101000000000000000000000000000186a0',
};
const abiBytes = (raw: string) => '0x' + raw.slice(2 + 128, 2 + 128 + Number(BigInt('0x' + raw.slice(66, 130))) * 2);

describe('BUILD-NORA-002 verified BRS OFT deployments', () => {
  it('reuses the canonical BRS identity and the chain-reported endpoint ids', () => {
    expect(LAYERZERO_V2_EIDS).toEqual({ [SOLANA]: 30168, [BASE]: 30184, [ETHEREUM]: 30101 });
    for (const chain of [BASE, ETHEREUM]) {
      const d = NORA_BRS_OFT_DEPLOYMENTS[chain]!;
      expect(d).toMatchObject({ kind: 'EVM_NATIVE_OFT', chain, oft: NORA_BRS.evm[chain], token: NORA_BRS.evm[chain], endpoint: LAYERZERO_V2_ENDPOINT,
        localDecimals: 6, sharedDecimals: 6, decimalConversionRate: 1, approvalRequired: false, confirmations: 16, eid: LAYERZERO_V2_EIDS[chain] });
      if (d.kind === 'EVM_NATIVE_OFT') expect(d.requiredDvns).toHaveLength(3);
    }
    expect(NORA_BRS_OFT_DEPLOYMENTS[SOLANA]).toMatchObject({ kind: 'SOLANA_NATIVE_OFT', mint: MINT, tokenProgram: NORA_BRS.solana.tokenProgram, eid: 30168, ld2sdRate: 1 });
    expect(Object.keys(NORA_BRS_OFT_DEPLOYMENTS).sort()).toEqual([BASE, ETHEREUM, SOLANA].sort());
  });
  it('pins every peer pair in both directions, and no other network', () => {
    const evmPeer = '0x' + BRS.slice(2).padStart(64, '0');
    expect(NORA_BRS_OFT_PEERS[BASE]).toEqual({ [ETHEREUM]: evmPeer, [SOLANA]: '0x051efdea885ea3ab9e2947dbf52838452179819777d4ba6d00b2963f5eb999d1' });
    expect(NORA_BRS_OFT_PEERS[ETHEREUM]![BASE]).toBe(evmPeer);
    expect(NORA_BRS_OFT_PEERS[SOLANA]).toEqual({ [BASE]: evmPeer, [ETHEREUM]: evmPeer });
    for (const [source, peers] of Object.entries(NORA_BRS_OFT_PEERS)) for (const destination of Object.keys(peers)) expect(NORA_BRS_OFT_PEERS[destination]![source]).toBeDefined();
  });
  it('records the enforced options exactly as the chain returned them', () => {
    expect(NORA_BRS_OFT_ENFORCED_OPTIONS[BASE]![ETHEREUM]).toBe(abiBytes(CHAIN.evmToEvm));
    expect(NORA_BRS_OFT_ENFORCED_OPTIONS[ETHEREUM]![BASE]).toBe(abiBytes(CHAIN.evmToEvm));
    expect(NORA_BRS_OFT_ENFORCED_OPTIONS[BASE]![SOLANA]).toBe(abiBytes(CHAIN.evmToSolana));
    expect(NORA_BRS_OFT_ENFORCED_OPTIONS[ETHEREUM]![SOLANA]).toBe(abiBytes(CHAIN.evmToSolana));
    expect(NORA_BRS_OFT_ENFORCED_OPTIONS[SOLANA]![BASE]).toBe('0x' + CHAIN.solanaPeerConfig.slice(8));
  });
  it('lists exactly the six directions, Solana-source ones verified but not executable', () => {
    expect(NORA_BRS_OFT_ROUTES.map(r => `${r.source}>${r.destination}:${r.status}`)).toEqual([
      `${BASE}>${ETHEREUM}:EXECUTABLE`, `${ETHEREUM}>${BASE}:EXECUTABLE`, `${BASE}>${SOLANA}:EXECUTABLE`, `${ETHEREUM}>${SOLANA}:EXECUTABLE`,
      `${SOLANA}>${BASE}:NOT_EXECUTABLE`, `${SOLANA}>${ETHEREUM}:NOT_EXECUTABLE`]);
    expect(noraBrsOftRoute(BASE, 'eip155:42161')).toBeNull();
    expect(noraBrsOftRoute(BASE, BASE)).toBeNull();
  });
  it('authorizes only canonical BRS on a registered route', () => {
    expect(layerZeroOftRefusal(BASE, BRS, SOLANA, MINT)).toBeNull();
    expect(layerZeroOftRefusal(ETHEREUM, BRS.toUpperCase().replace('0X', '0x'), BASE, BRS)).toBeNull();
    expect(layerZeroOftRefusal(SOLANA, MINT, BASE, BRS)).toBe('LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED');
    expect(layerZeroOftRefusal(BASE, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ETHEREUM, BRS)).toBe('LAYERZERO_ASSET_NOT_REGISTERED');
    expect(layerZeroOftRefusal(BASE, BRS, SOLANA, 'BRS2CELW6Cueo2mrMUVvAr5GDT7Pw8TeostC2JLMpBk4')).toBe('LAYERZERO_ASSET_NOT_REGISTERED');
    expect(layerZeroOftRefusal(BASE, BRS, 'eip155:10', BRS)).toBe('LAYERZERO_ROUTE_NOT_REGISTERED');
    expect(layerZeroOftRefusal(BASE, null, ETHEREUM, BRS)).toBe('LAYERZERO_ASSET_NOT_REGISTERED');
  });
});
