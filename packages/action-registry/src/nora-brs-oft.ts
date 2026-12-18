// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-NORA-002: the verified LayerZero V2 OFT deployments of Nora Finance's BRS (canonical identity: `nora-brs.ts`, BUILD-NORA-001).
 *
 * Nothing here is inferred from the same token existing on two networks. Every value was read from mainnet, read-only, on 2026-12-18:
 *  - Base (block ≈ 72,066,000, mainnet.base.org) and Ethereum (block ≈ 26,657,800, ethereum-rpc.publicnode.com): the BRS ERC-20 itself is a
 *    native OFT (`token()` returns its own address, `approvalRequired()` false: `send` burns from the sender and the destination mints),
 *    `oftVersion()` = (0x02e49c2c, 1), `sharedDecimals()` = 6 = `decimals()`, `decimalConversionRate()` = 1 (no dust), `endpoint()` = the
 *    LayerZero EndpointV2, whose `eid()` is 30184 on Base and 30101 on Ethereum. The token is an EIP-1967 proxy (admin slot empty: upgrades go
 *    through its owner); the implementation and its runtime code hash are pinned below, so an upgrade fails closed until it is re-verified.
 *  - `peers(eid)`: Base ⇄ Ethereum peer each other (the same address); both peer Solana (30168) to the OFT store below. Polygon (30109) and
 *    Optimism (30111) are also peered on chain and are deliberately not registered here (outside this build).
 *  - Endpoint `getSendLibrary`/`getReceiveLibrary`/`getConfig`: SendUln302 with 16 confirmations and three required DVNs, no optional DVN, and
 *    the executor below; `enforcedOptions(eid, SEND)` as pinned below (lzReceive gas toward EVM; compute units and 2,039,280 lamports toward
 *    Solana, the rent of a recipient's associated token account, which the OFT program creates when it is missing).
 *  - Solana (slot ≈ 483,034,000, api.mainnet-beta.solana.com): OFT program `oftBRW…` (upgradeable, authority Nora's Squads vault, deployed
 *    at slot 463,592,580); OFT store `LzSyZ…` of type Native (burn/mint, `ld2sd_rate` 1, default fee 0 bps, not paused) for the BRS mint, its
 *    endpoint program the LayerZero EndpointV2 (`76y77…`); the mint authority is a 1-of-2 SPL multisig whose signers include the store. Peer
 *    configs (seeds "Peer", store, big-endian eid) for 30101 and 30184 name the EVM BRS address and enforce lzReceive gas 100,000.
 *
 * These facts are the chain's, and they are re-read before every quote and every execution (`layerzero-oft.ts` in the app): any drift fails closed.
 * They were cross-checked on 2026-12-18 against Nora's Addresses and Bridging pages (https://docs.nora.finance/integrate/addresses,
 * https://docs.nora.finance/integrate/flows/bridging): the addresses, program, store, escrow, admin and endpoint ids all match.
 */
import { NORA_BRS } from './nora-brs.js';

export const LAYERZERO_V2_SOURCE = Object.freeze({ checkedAt: '2026-12-18', method: 'READ_ONLY_MAINNET_RPC',
  docs: 'https://docs.layerzero.network/', scan: 'https://layerzeroscan.com/', nora: 'https://docs.nora.finance/integrate/addresses' });
/** LayerZero V2 mainnet endpoint ids, as each chain's EndpointV2 `eid()` returns them (Solana: the OFT's peer key). */
export const LAYERZERO_V2_EIDS = Object.freeze({ 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 30168, 'eip155:8453': 30184, 'eip155:1': 30101 } as Readonly<Record<string, number>>);
/** LayerZero EndpointV2 on Base and Ethereum (same address), and the EndpointV2 program on Solana. */
export const LAYERZERO_V2_ENDPOINT = '0x1a44076050125825900e736c501f859c50fe728c';
export const LAYERZERO_V2_SOLANA_ENDPOINT = '76y77prsiCMvXMjuoZ5VRrhG5qYBrUMYTE5WgHqgjEn6';
/** OApp message type of a plain OFT send (`SEND`); `SEND_AND_CALL` (2) is never used by FloFi (no compose message). */
export const OFT_MSG_TYPE_SEND = 1;

export type NoraBrsEvmOft = {
  readonly kind: 'EVM_NATIVE_OFT'; readonly chain: string; readonly eid: number; readonly oft: string; readonly token: string;
  readonly implementation: string; readonly implementationCodeSha256: string; readonly proxyCodeSha256: string;
  readonly endpoint: string; readonly endpointCodeSha256: string; readonly owner: string;
  readonly oftInterfaceId: '0x02e49c2c'; readonly oftVersion: 1; readonly localDecimals: 6; readonly sharedDecimals: 6; readonly decimalConversionRate: 1;
  readonly approvalRequired: false; readonly sendLibrary: string; readonly receiveLibrary: string; readonly executor: string;
  readonly confirmations: number; readonly requiredDvns: readonly string[];
};
export type NoraBrsSolanaOft = {
  readonly kind: 'SOLANA_NATIVE_OFT'; readonly chain: string; readonly eid: number; readonly program: string; readonly programData: string;
  readonly upgradeAuthority: string; readonly deploymentSlot: number; readonly store: string; readonly escrow: string; readonly mint: string;
  readonly tokenProgram: string; readonly endpointProgram: string; readonly mintAuthority: string; readonly admin: string; readonly ld2sdRate: 1;
  readonly localDecimals: 6; readonly sharedDecimals: 6; readonly defaultFeeBps: 0;
  /** PeerConfig PDAs (seeds "Peer", store, big-endian remote eid) of the registered EVM peers. */ readonly peerConfigs: Readonly<Record<string, string>>;
};
export type NoraBrsOftDeployment = NoraBrsEvmOft | NoraBrsSolanaOft;

const BASE = 'eip155:8453', ETHEREUM = 'eip155:1', SOLANA = NORA_BRS.solana.chain;
const brsEvm = NORA_BRS.evm[BASE]!;
const evm = (chain: string, x: Omit<NoraBrsEvmOft, 'kind' | 'chain' | 'oft' | 'token' | 'endpoint' | 'oftInterfaceId' | 'oftVersion' | 'localDecimals' | 'sharedDecimals' |
  'decimalConversionRate' | 'approvalRequired' | 'implementation' | 'owner'>): NoraBrsEvmOft => Object.freeze({ kind: 'EVM_NATIVE_OFT', chain, oft: brsEvm, token: brsEvm,
  endpoint: LAYERZERO_V2_ENDPOINT, oftInterfaceId: '0x02e49c2c', oftVersion: 1, localDecimals: 6, sharedDecimals: 6, decimalConversionRate: 1, approvalRequired: false,
  implementation: '0x55540408f327636c7e16994fd10ee5b46c0825d1', owner: '0xaaaaafeed42dfc6384249758271bef2e8324b125', ...x,
  requiredDvns: Object.freeze([...x.requiredDvns]) });

export const NORA_BRS_OFT_DEPLOYMENTS: Readonly<Record<string, NoraBrsOftDeployment>> = Object.freeze({
  [BASE]: evm(BASE, { eid: 30184, implementationCodeSha256: '9fcdc1daa02352a6aefa477b4b86b9be79050816b4490847d67b493cc6085247',
    proxyCodeSha256: '279556bd1f8e666ea557fea80a1feeef8f1c20dba89bbcf9f9a8589e71d1d434',
    endpointCodeSha256: '785be5e1e7011c7142c22a4c2094f47c28bb8507edf82472cf1c4f7526364411',
    sendLibrary: '0xb5320b0b3a13cc860893e2bd79fcd7e13484dda2', receiveLibrary: '0xc70ab6f32772f59fbfc23889caf4ba3376c84baf',
    executor: '0x2cca08ae69e0c44b18a57ab2a87644234daebae4', confirmations: 16,
    requiredDvns: ['0x554833698ae0fb22ecc90b01222903fd62ca4b47', '0x93ac538152e1bc4f093ae5666ee9fd1d84f4f4bf', '0x9e059a54699a285714207b43b055483e78faac25'] }),
  [ETHEREUM]: evm(ETHEREUM, { eid: 30101, implementationCodeSha256: '23c9fa7c5c465aa400b612f2e13b2f6af620487e7b07980bff72a7f4c5574290',
    proxyCodeSha256: 'f60810cad2931789c74163546336fd7c7bf3fc3ec6eba99bbd819f0f164c1f85',
    endpointCodeSha256: '344d48a336f08651dc1a643b45d80c5197d6ed33ff49ce4b694dacb98d711fd0',
    sendLibrary: '0xbb2ea70c9e858123480642cf96acbcce1372dce1', receiveLibrary: '0xc02ab410f0734efa3f14628780e6e695156024c2',
    executor: '0x173272739bd7aa6e4e214714048a9fe699453059', confirmations: 16,
    requiredDvns: ['0x3a4636e9ab975d28d3af808b4e1c9fd936374e30', '0x589dedbd617e0cbcb916a9223f4d1300c294236b', '0xa4fe5a5b9a846458a70cd0748228aed3bf65c2cd'] }),
  [SOLANA]: Object.freeze({ kind: 'SOLANA_NATIVE_OFT', chain: SOLANA, eid: 30168, program: 'oftBRWDv3cK6DSei44HnwBABHYynNTTQSEkFqTjUh2e',
    programData: 'Ar3gZHhvK9DbqPdWkCpU4wAkwNvs7gJrEDc4uVXMSRTH', upgradeAuthority: 'AnPh3ST2XagcAZ1S8B1zgxxzFmEhEXAoVSnv3Xqx1Mfh', deploymentSlot: 463_592_580,
    store: 'LzSyZHztuuHBcgLwQNX5ViYTdeeb6p7iMRYJjjesjVr', escrow: 'FJSzLfUH8UzKAPNqnjeWNAC4jYPvX49L74Y2Jubc9GtF', mint: NORA_BRS.solana.mint,
    tokenProgram: NORA_BRS.solana.tokenProgram, endpointProgram: LAYERZERO_V2_SOLANA_ENDPOINT, mintAuthority: 'mintBGnuBGthhPhr9YvJpvWAk1sdizRef9FLZ1cMjTs',
    admin: 'AnPh3ST2XagcAZ1S8B1zgxxzFmEhEXAoVSnv3Xqx1Mfh', ld2sdRate: 1, localDecimals: 6, sharedDecimals: 6, defaultFeeBps: 0,
    peerConfigs: Object.freeze({ [ETHEREUM]: '8CH3iitChmMqX6zJKNL9ezgg511BuG6CjKj7Uqsdxg91', [BASE]: 'JE6Ju6cuMCnPwKTxyzt4vnTQfG6tf6DgMpUyk7mbV5QR' }) }),
});

/** The 32-byte peer each deployment trusts for a remote network (`peers(eid)` on EVM, `PeerConfig.peer_address` on Solana), lower-case hex. */
const SOLANA_STORE_BYTES32 = '0x051efdea885ea3ab9e2947dbf52838452179819777d4ba6d00b2963f5eb999d1';
const EVM_BRS_BYTES32 = '0x' + brsEvm.slice(2).padStart(64, '0');
export const NORA_BRS_OFT_PEERS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  [BASE]: Object.freeze({ [ETHEREUM]: EVM_BRS_BYTES32, [SOLANA]: SOLANA_STORE_BYTES32 }),
  [ETHEREUM]: Object.freeze({ [BASE]: EVM_BRS_BYTES32, [SOLANA]: SOLANA_STORE_BYTES32 }),
  [SOLANA]: Object.freeze({ [BASE]: EVM_BRS_BYTES32, [ETHEREUM]: EVM_BRS_BYTES32 }),
});
/**
 * `enforcedOptions(dstEid, SEND)` (type-3 options) as read on chain. FloFi adds no options of its own: what the destination executes is
 * exactly what Nora enforced, and the messaging fee quoted on chain pays for it.
 */
export const NORA_BRS_OFT_ENFORCED_OPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  // lzReceive gas 80,000 toward an EVM peer.
  [BASE]: Object.freeze({ [ETHEREUM]: '0x00030100110100000000000000000000000000013880',
    // lzReceive 200,000 compute units and 2,039,280 lamports (associated token account rent) toward Solana.
    [SOLANA]: '0x00030100210100000000000000000000000000030d40000000000000000000000000001f1df0' }),
  [ETHEREUM]: Object.freeze({ [BASE]: '0x00030100110100000000000000000000000000013880',
    [SOLANA]: '0x00030100210100000000000000000000000000030d40000000000000000000000000001f1df0' }),
  // lzReceive gas 100,000 toward either EVM peer (PeerConfig.enforced_options.send).
  [SOLANA]: Object.freeze({ [BASE]: '0x000301001101000000000000000000000000000186a0', [ETHEREUM]: '0x000301001101000000000000000000000000000186a0' }),
});

export type NoraBrsOftRoute = { readonly source: string; readonly destination: string;
  /** EXECUTABLE: quoted, simulated and executed by FloFi's Universal Router. NOT_EXECUTABLE: verified on chain, but FloFi cannot build the source transaction. */
  readonly status: 'EXECUTABLE' | 'NOT_EXECUTABLE'; readonly reason: string | null };
/**
 * The six directed routes between the three verified deployments. Solana-source sends need the LayerZero endpoint's send-library, executor,
 * DVN and price-feed accounts (43 accounts and an address lookup table in Nora's own sends); FloFi does not build them yet, so Solana → Base and
 * Solana → Ethereum are verified on chain but not executable (`LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED`).
 */
export const NORA_BRS_OFT_ROUTES: readonly NoraBrsOftRoute[] = Object.freeze([
  { source: BASE, destination: ETHEREUM, status: 'EXECUTABLE', reason: null },
  { source: ETHEREUM, destination: BASE, status: 'EXECUTABLE', reason: null },
  { source: BASE, destination: SOLANA, status: 'EXECUTABLE', reason: null },
  { source: ETHEREUM, destination: SOLANA, status: 'EXECUTABLE', reason: null },
  { source: SOLANA, destination: BASE, status: 'NOT_EXECUTABLE', reason: 'LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED' },
  { source: SOLANA, destination: ETHEREUM, status: 'NOT_EXECUTABLE', reason: 'LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED' },
].map(r => Object.freeze(r as NoraBrsOftRoute)));

/** The registered route between two networks, or null: any other combination is unsupported, never guessed. */
export const noraBrsOftRoute = (source: string, destination: string): NoraBrsOftRoute | null =>
  NORA_BRS_OFT_ROUTES.find(r => r.source === source && r.destination === destination) ?? null;
/**
 * Why a LayerZero OFT request is not executable, or null when it is: both tokens must be exactly Nora's BRS on a registered route. Only canonical
 * BRS is authorized in this build; no other OFT, adapter or contract is accepted, whatever it claims.
 */
export function layerZeroOftRefusal(source: string, sourceToken: string | null, destination: string, destinationToken: string | null): string | null {
  const route = noraBrsOftRoute(source, destination);
  if (!route) return 'LAYERZERO_ROUTE_NOT_REGISTERED';
  const same = (chain: string, token: string | null) => token !== null && (chain === SOLANA ? token === NORA_BRS.solana.mint : token.toLowerCase() === NORA_BRS.evm[chain]);
  if (!same(source, sourceToken) || !same(destination, destinationToken)) return 'LAYERZERO_ASSET_NOT_REGISTERED';
  return route.reason;
}
