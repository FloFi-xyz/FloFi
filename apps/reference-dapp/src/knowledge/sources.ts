// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P01, P02): the documents FloFi's knowledge is made of, and nothing else. A document is read only when it is listed here, from the repository its publisher keeps it
 * in, at a path a person reviewed. It is public documentation: no conversation, wallet, position or customer data is ever a source.
 *
 *   license   FloFi keeps and quotes only text whose license allows it. Aave's, Kamino's and Across's documentation does not (Business Source License; Aave's grant also excludes what helps funds
 *             leave Aave, and FloFi compares markets), and Arbitrum's and OP's state none: FloFi says what they establish in its own words (`notes.ts`), with the link to the original.
 *   revision  `branch` follows the publisher. `pinned` is one commit, for a text whose later versions have another license (Orca, since 2025-02-27).
 *   refresh   how often the publisher is asked whether a text changed. Prices, rates, quotes, routes and chain state are never documents: live tools read them.
 *
 * What a document says a protocol does is no statement of what FloFi can execute: that is the capability registry's alone. Pure: no I/O.
 */
export const KNOWLEDGE_PROTOCOLS = ['aave', 'uniswap', 'jupiter', 'orca', 'raydium', 'kamino', 'across', 'chainlink', 'circle'] as const;
export type KnowledgeProtocol = (typeof KNOWLEDGE_PROTOCOLS)[number];
export const KNOWLEDGE_NETWORKS = ['ethereum', 'base', 'arbitrum', 'solana', 'bitcoin'] as const;
export type KnowledgeNetwork = (typeof KNOWLEDGE_NETWORKS)[number];
export const KNOWLEDGE_TOPICS = ['NETWORKS', 'TOKENS', 'SWAPS', 'BRIDGES', 'LENDING', 'LIQUIDITY', 'YIELD', 'STABLECOINS', 'FEES', 'ORACLES', 'WALLETS', 'FLOFI'] as const;
export type KnowledgeTopic = (typeof KNOWLEDGE_TOPICS)[number];
/** OFFICIAL: the publisher's own text. FLOFI: FloFi's own words. */
export type KnowledgeKind = 'OFFICIAL' | 'FLOFI';
/** Days between two checks of a text with its publisher. FIXED: a pinned revision, or text that ships with FloFi. */
export const REFRESH_DAYS = Object.freeze({ PROTOCOL: 7, NETWORK: 14, CONCEPT: 30, STANDARD: 90, FIXED: null });
export type Refresh = keyof typeof REFRESH_DAYS;
export type KnowledgeSource = { readonly id: string; readonly kind: KnowledgeKind; readonly publisher: string; readonly license: string; readonly language: 'EN' | 'PT'; /** The page a person opens. Null: FloFi's own text. */ readonly url: string | null;
  readonly protocol: KnowledgeProtocol | null; readonly network: KnowledgeNetwork | null; readonly topic: KnowledgeTopic; readonly refresh: Refresh; readonly format: 'MARKDOWN' | 'MEDIAWIKI';
  /** Where the text is read. Null: it ships with FloFi. */ readonly origin: { readonly repository: string; readonly revision: string; readonly path: string } | null };

type Collection = Pick<KnowledgeSource, 'publisher' | 'license' | 'refresh'> & { readonly key: string; readonly repository: string; readonly revision: string; readonly path: (page: string) => string; readonly url: (page: string) => string;
  readonly format?: KnowledgeSource['format']; readonly protocol?: KnowledgeProtocol; readonly network?: KnowledgeNetwork; readonly pages: Partial<Record<KnowledgeTopic, readonly string[]>>; /** Pages about one network, in a collection about more. */ readonly networks?: Readonly<Record<string, KnowledgeNetwork>> };
const blob = (repository: string, revision: string, path: (page: string) => string) => (page: string) => `https://github.com/${repository}/blob/${revision}/${path(page).split('/').map(encodeURIComponent).join('/')}`;
const ORCA_APACHE = '964f84d88e9cc5a72a254f4d4e20c95b61789445', orcaPath = (page: string) => `docs/whirlpool/docs/${page}`, uniswapPath = (page: string) => `content/${page}.mdx`, circlePath = (page: string) => `doc/${page}.md`;

const COLLECTIONS: readonly Collection[] = [
  { key: 'ethereum', publisher: 'ethereum.org', license: 'MIT', refresh: 'CONCEPT', repository: 'ethereum/ethereum-org-website', revision: 'dev', path: page => `public/content/${page}/index.md`, url: page => `https://ethereum.org/${page}/`,
    pages: {
      NETWORKS: ['developers/docs/intro-to-ethereum', 'developers/docs/transactions', 'developers/docs/blocks', 'developers/docs/scaling', 'developers/docs/scaling/optimistic-rollups', 'developers/docs/scaling/zk-rollups', 'developers/docs/consensus-mechanisms/pos'],
      TOKENS: ['developers/docs/standards/tokens/erc-20', 'developers/docs/standards/tokens/erc-4626', 'developers/docs/intro-to-ether', 'guides/how-to-id-scam-tokens', 'real-world-assets'],
      SWAPS: ['developers/docs/mev', 'guides/how-to-swap-tokens', 'developers/docs/design-and-ux/dex-design-best-practice'], BRIDGES: ['bridges', 'developers/docs/bridges', 'guides/how-to-use-a-bridge'], FEES: ['developers/docs/gas'], ORACLES: ['developers/docs/oracles'],
      YIELD: ['staking/pools', 'staking/withdrawals', 'staking/solo', 'restaking', 'developers/docs/consensus-mechanisms/pos/rewards-and-penalties'],
      WALLETS: ['developers/docs/accounts', 'roadmap/account-abstraction', 'roadmap/pectra/7702', 'guides/how-to-revoke-token-access', 'guides/how-to-check-and-remove-eip-7702-delegation', 'developers/docs/smart-contracts/security'] },
    networks: { 'developers/docs/transactions': 'ethereum', 'developers/docs/gas': 'ethereum', 'developers/docs/consensus-mechanisms/pos': 'ethereum', 'developers/docs/intro-to-ethereum': 'ethereum', 'developers/docs/intro-to-ether': 'ethereum' } },
  { key: 'erc', publisher: 'Ethereum Improvement Proposals', license: 'CC0-1.0', refresh: 'STANDARD', repository: 'ethereum/ERCs', revision: 'master', path: page => `ERCS/erc-${page}.md`, url: page => `https://eips.ethereum.org/EIPS/eip-${page}`,
    pages: { TOKENS: ['20', '2612', '4626'], WALLETS: ['4337'] } },
  { key: 'uniswap', publisher: 'Uniswap Labs', license: 'MIT', refresh: 'PROTOCOL', repository: 'Uniswap/docs', revision: 'main', path: uniswapPath, url: blob('Uniswap/docs', 'main', uniswapPath), protocol: 'uniswap',
    pages: { SWAPS: ['get-started/concepts/how-uniswap-works', 'get-started/concepts/traders/swaps', 'protocols/v2/concepts/pricing', 'liquidity/uniswapx/overview', 'liquidity/uniswapx/concepts/auction-types'],
      LIQUIDITY: ['get-started/concepts/fees', 'get-started/concepts/hooks', 'get-started/concepts/glossary', 'get-started/concepts/liquidity-providers/concentrated-liquidity',
        'get-started/concepts/liquidity-providers/range-orders', 'protocols/v2/concepts/pools', 'protocols/v2/concepts/understanding-returns', 'protocols/v3/overview', 'protocols/v3/concepts/liquidity-mining', 'protocols/v4/overview', 'protocols/v4/concepts/architecture',
        'protocols/v4/concepts/dynamic-fees', 'protocols/v4/concepts/hooks', 'protocols/protocol-fee/overview'],
      ORACLES: ['protocols/v3/concepts/price-oracles'], TOKENS: ['protocols/v3/concepts/unsupported-tokens'], WALLETS: ['protocols/permit2/overview', 'protocols/permit2/concepts/allowance-transfer', 'protocols/permit2/concepts/signature-transfer'] } },
  { key: 'orca', publisher: 'Orca', license: 'Apache-2.0', refresh: 'FIXED', repository: 'orca-so/whirlpools', revision: ORCA_APACHE, path: orcaPath, url: blob('orca-so/whirlpools', ORCA_APACHE, orcaPath), protocol: 'orca', network: 'solana',
    pages: { LIQUIDITY: ['02-Architecture Overview/02-Price & Ticks.md', '02-Architecture Overview/04-Tokenized Positions.md', '02-Architecture Overview/05-Whirlpool Fees.md', '02-Architecture Overview/06-Whirlpool Parameters.mdx',
      '02-Architecture Overview/07-TokenExtensions Support.md', '03-Whirlpools SDKs/01-Whirlpools/04-Position Management/04-Harvest.mdx', '03-Whirlpools SDKs/01-Whirlpools/04-Position Management/05-Close Position.mdx'], SWAPS: ['03-Whirlpools SDKs/01-Whirlpools/05-Trade.mdx'] } },
  { key: 'raydium', publisher: 'Raydium', license: 'Apache-2.0', refresh: 'PROTOCOL', repository: 'raydium-io/raydium-clmm', revision: 'master', path: page => page, url: blob('raydium-io/raydium-clmm', 'master', page => page), protocol: 'raydium', network: 'solana', pages: { LIQUIDITY: ['README.md'] } },
  { key: 'solana', publisher: 'Solana Foundation', license: 'GPL-3.0', refresh: 'NETWORK', repository: 'solana-foundation/solana-com', revision: 'main', path: page => `apps/docs/content/docs/en/${page}.mdx`, url: page => `https://solana.com/docs/${page.replace(/\/index$/, '')}`, network: 'solana',
    pages: { NETWORKS: ['core/transactions/index', 'core/transactions/confirmation', 'core/transactions/versioned-transactions', 'core/transactions/durable-nonces', 'core/accounts/index', 'defi/finality', 'defi/mev-protection'],
      FEES: ['core/fees/index', 'core/fees/fee-structure', 'core/fees/compute-budget', 'core/fees/fee-sponsorship', 'core/rent'],
      TOKENS: ['tokens/basics/create-token-account', 'tokens/basics/freeze-account', 'tokens/basics/set-authority', 'tokens/basics/sync-native', 'tokens/basics/close-account', 'payments/send-payments/verify-address'],
      WALLETS: ['tokens/basics/approve-delegate', 'core/wallets'], YIELD: ['references/staking/index', 'references/staking/stake-accounts'] } },
  { key: 'chainlink', publisher: 'Chainlink', license: 'MIT', refresh: 'PROTOCOL', repository: 'smartcontractkit/documentation', revision: 'main', path: page => `src/content/${page}.mdx`, url: page => `https://docs.chain.link/${page.replace(/\/index$/, '')}`, protocol: 'chainlink',
    pages: { ORACLES: ['data-feeds/index', 'data-feeds/price-feeds/index', 'data-feeds/selecting-data-feeds', 'data-feeds/l2-sequencer-feeds', 'data-feeds/developer-responsibilities'] } },
  { key: 'circle', publisher: 'Circle', license: 'Apache-2.0', refresh: 'PROTOCOL', repository: 'circlefin/stablecoin-evm', revision: 'master', path: circlePath, url: blob('circlefin/stablecoin-evm', 'master', circlePath), protocol: 'circle', pages: { STABLECOINS: ['tokendesign', 'bridged_USDC_standard', 'masterminter'] } },
  { key: 'bip', publisher: 'Bitcoin Improvement Proposals', license: 'BSD-2-Clause or public domain', refresh: 'STANDARD', repository: 'bitcoin/bips', revision: 'master', path: page => `bip-${page}.mediawiki`, url: blob('bitcoin/bips', 'master', page => `bip-${page}.mediawiki`), format: 'MEDIAWIKI', network: 'bitcoin',
    pages: { FEES: ['0125'], WALLETS: ['0173', '0350'], NETWORKS: ['0141'] } },
];

const idOf = (key: string, page: string) => `${key}/${page.replace(/\.mdx?$/, '').toLowerCase().replace(/[^a-z0-9/]+/g, '-').replace(/(^|\/)-+|-+(?=\/|$)/g, '$1')}`;
/** The publishers' own documents. FloFi's are in `notes.ts`. */
export const PUBLISHED_SOURCES: readonly KnowledgeSource[] = Object.freeze(COLLECTIONS.flatMap(({ key, publisher, license, refresh, repository, revision, path, url, format = 'MARKDOWN', protocol = null, network = null, networks = {}, pages }) =>
  Object.entries(pages).flatMap(([topic, list]) => list.map((page): KnowledgeSource => Object.freeze({ id: idOf(key, page), kind: 'OFFICIAL', publisher, license, language: 'EN', url: url(page), protocol, network: networks[page] ?? network, topic: topic as KnowledgeTopic, refresh, format,
    origin: Object.freeze({ repository, revision, path: path(page) }) })))));
