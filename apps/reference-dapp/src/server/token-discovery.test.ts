// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A03): tokens outside the catalog, over closed in-process chains and a fake indexer. No network, no real token. */
import { describe, expect, it, vi } from 'vitest';
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { abiString, CHAIN_NOW, catalogAssetOf, EVM_WALLET, mintAt, SOLANA_USDC, SOLANA_WALLET, tokenAt, wordOf, worldSeams, type FakeWorld, type RpcCall } from '../test-utils/portfolio-chain-fixtures';
import { alchemyTokenIndexer, decodeTokenString, DISCOVERY_MAX_TOKENS, DISCOVERY_PAGES, discoverWalletTokens, suspiciousToken, tokenText, type TokenDiscoverySeams, type TokenIndexer } from './token-discovery';
import { readWalletPortfolio } from './wallet-portfolio';

const DAI = tokenAt(0xd1), NEW = tokenAt(0xe1), OTHER = tokenAt(0xe2), HOSTILE = tokenAt(0xe3), ONE = '0x' + '1'.padStart(64, '0');
const listing = (...addresses: readonly string[]) => ({ tokenBalances: addresses.map(contractAddress => ({ contractAddress, tokenBalance: ONE })) });
async function discover(world: FakeWorld, seams: TokenDiscoverySeams = {}, wallet: 'evm' | 'solana' = 'evm', env: Record<string, string> = {}) {
  const wired = worldSeams(world);
  const read = await readWalletPortfolio(wallet === 'evm' ? { evm: EVM_WALLET, solana: null } : { evm: null, solana: SOLANA_WALLET }, {}, wired);
  const networks = await discoverWalletTokens(read, env, { wallet: wired, now: () => CHAIN_NOW, ...seams });
  return { read, networks, of: (id: string) => networks.find(network => network.networkId === id)! };
}

describe('EVM discovery', () => {
  it('takes only addresses from the indexer: balance, decimals and text are read on chain, and the catalog stays the catalog', async () => {
    const aave = AAVE_V3_MARKETS.find(market => market.chain === 'eip155:8453')!.primary, log: RpcCall[] = [];
    const indexer = vi.fn<TokenIndexer>(async () => ({ tokenBalances: [
      // The indexer's figure, decimals and name are never used: this one says 1, the chain says 2.5 tokens.
      { contractAddress: NEW.toUpperCase().replace('0X', '0x'), tokenBalance: ONE, decimals: 0, symbol: 'LIES' }, { contractAddress: OTHER, tokenBalance: ONE }, { contractAddress: DAI, tokenBalance: ONE },
      { contractAddress: aave.aToken, tokenBalance: ONE }, { contractAddress: aave.variableDebtToken, tokenBalance: ONE }, { contractAddress: tokenAt(0xe9), tokenBalance: '0x0' }, { contractAddress: 'nope' }, null] }));
    const { read, networks, of } = await discover({ log, catalogs: { base: [catalogAssetOf('base', 'DAI', DAI, 18)] }, evm: { base: { native: 1n, balances: { [DAI]: 5n, [NEW]: 2_500n, [OTHER]: 0n, [aave.aToken]: 9n },
      tokens: { [NEW]: { decimals: 3, symbol: 'NEW', name: 'New Token' }, [OTHER]: { decimals: 3, symbol: 'GONE' } } }, robinhood: {} } }, { indexer });
    expect(of('base')).toEqual({ networkId: 'base', status: 'COMPLETE', code: null, observedAt: CHAIN_NOW.toISOString(), tokens: [{ networkId: 'base', chain: 'eip155:8453', address: NEW, symbol: 'NEW', name: 'New Token',
      decimals: 3, units: '2500', displayUnits: '2500', displayBasis: 'RAW', unavailableCode: null, kind: 'LIQUID', suspicious: false, source: 'INDEXER' }] });
    expect(indexer.mock.calls.map(([network, owner, pageKey]) => [network, owner, pageKey])).toEqual([['base', EVM_WALLET, null]]);
    // The wallet snapshot itself did not change: a discovered token is in no picker, percentage or count of it.
    expect(read.holdings.map(holding => holding.address)).toEqual([null, DAI]);
    expect(read.unlisted).toBe(0);
    // No other network was asked: off, or without an indexed source.
    expect(networks.map(network => [network.networkId, network.status])).toEqual([['ethereum', 'UNSUPPORTED'], ['base', 'COMPLETE'], ['arbitrum-one', 'UNSUPPORTED'], ['robinhood', 'UNSUPPORTED']]);
    expect(of('robinhood').code).toBe('DISCOVERY_NETWORK_UNSUPPORTED');
    expect(new Set(log.map(call => call.method))).toEqual(new Set(['eth_chainId', 'eth_blockNumber', 'eth_getCode', 'eth_call']));
  });

  it('says NOT_CONFIGURED without a key and UNAVAILABLE when the provider or the chain fails, never an empty wallet', async () => {
    const world: FakeWorld = { evm: { base: { native: 1n, balances: { [NEW]: 5n } } } };
    expect((await discover(world)).of('base')).toEqual({ networkId: 'base', status: 'NOT_CONFIGURED', code: 'DISCOVERY_NOT_CONFIGURED', observedAt: null, tokens: [] });
    expect((await discover(world, { indexer: async () => { throw new Error('DISCOVERY_PROVIDER_RATE_LIMITED'); } })).of('base')).toMatchObject({ status: 'UNAVAILABLE', code: 'DISCOVERY_PROVIDER_RATE_LIMITED' });
    expect((await discover(world, { indexer: async () => { throw new Error('secret text from a provider'); } })).of('base')).toMatchObject({ status: 'UNAVAILABLE', code: 'DISCOVERY_UNAVAILABLE', tokens: [] });
    for (const answer of [null, {}, { tokenBalances: 'x' }, { ...listing(NEW), pageKey: 7 }]) expect((await discover(world, { indexer: async () => answer })).of('base')).toMatchObject({ status: 'UNAVAILABLE', code: 'DISCOVERY_PROVIDER_INVALID' });
    // A network whose balances could not be read is not looked at either.
    const indexer = vi.fn<TokenIndexer>(async () => listing(NEW));
    expect((await discover({ evm: { base: { fail: true } } }, { indexer })).of('base')).toMatchObject({ status: 'UNAVAILABLE', code: 'PUBLIC_RPC_UNAVAILABLE' });
    expect(indexer).not.toHaveBeenCalled();
    // An abandoned look stops at its budget.
    expect((await discover(world, { indexer: () => new Promise(() => undefined), budgetMs: 20 })).of('base')).toMatchObject({ status: 'UNAVAILABLE', code: 'DISCOVERY_TIMEOUT' });
  });

  it('never sends a MOCKED chain\'s wallet to the indexer', async () => {
    const indexer = vi.fn<TokenIndexer>(async () => listing(NEW));
    expect((await discover({ modes: { base: 'harness' }, evm: { base: { native: 1n } } }, { indexer })).of('base').status).toBe('NOT_CONFIGURED');
    expect(indexer).not.toHaveBeenCalled();
  });

  it('follows pages up to its bound and says when it stopped', async () => {
    const many = Array.from({ length: DISCOVERY_MAX_TOKENS + 5 }, (_, i) => tokenAt(0x1000 + i)), balances = Object.fromEntries(many.map(address => [address, 7n]));
    const tokens = Object.fromEntries(many.map(address => [address, { decimals: 0, symbol: 'T' }]));
    const pages = vi.fn<TokenIndexer>(async (_network, _owner, pageKey) => pageKey === null ? { ...listing(...many.slice(0, 50)), pageKey: 'next' } : listing(...many.slice(50)));
    const two = (await discover({ evm: { base: { balances, tokens } } }, { indexer: pages })).of('base');
    expect(pages).toHaveBeenCalledTimes(2);
    expect(two).toMatchObject({ status: 'PARTIAL', code: 'DISCOVERY_TOKEN_LIMIT' });
    expect(two.tokens).toHaveLength(DISCOVERY_MAX_TOKENS);
    const endless = vi.fn<TokenIndexer>(async () => ({ ...listing(NEW), pageKey: 'again' }));
    expect((await discover({ evm: { base: { balances: { [NEW]: 1n }, tokens: { [NEW]: { decimals: 0, symbol: 'T' } } } } }, { indexer: endless })).of('base')).toMatchObject({ status: 'PARTIAL', tokens: [{ address: NEW }] });
    expect(endless).toHaveBeenCalledTimes(DISCOVERY_PAGES);
  });

  it('isolates a contract that breaks its whole batch, keeps the others, and never lets a stranger\'s token make a wallet incomplete for good', async () => {
    const good = Array.from({ length: 9 }, (_, i) => tokenAt(0x2000 + i)), all = [...good.slice(0, 4), HOSTILE, ...good.slice(4)], refuses = tokenAt(0x3000);
    const look = async (hostile: boolean | 'always') => (await discover({ evm: { base: { balances: { ...Object.fromEntries(all.map(address => [address, 3n])), [refuses]: 'revert' },
      tokens: { ...Object.fromEntries(good.map(address => [address, { decimals: 6, symbol: 'OK' }])), [HOSTILE]: { hostile }, [refuses]: { decimals: 6, symbol: 'NO' } } } } }, { indexer: async () => listing(...all, refuses) })).of('base');
    // Asked alone, both contracts say they state no balance: nothing a person could hold is missing.
    const found = await look(true);
    expect(found).toMatchObject({ status: 'COMPLETE', code: null });
    expect(found.tokens.map(token => token.address).sort()).toEqual([...good].sort());
    // A read that fails even alone proves nothing: that stays a gap, and the others are kept.
    const broken = await look('always');
    expect(broken).toMatchObject({ status: 'PARTIAL', code: 'DISCOVERY_TOKEN_UNCHECKED' });
    expect(broken.tokens.map(token => token.address).sort()).toEqual([...good].sort());
  });

  it('classifies what answers like a receipt or a debt token, and marks a contract that is no proper token', async () => {
    const word = '0x' + '2'.padStart(64, '0'), receipts = { [tokenAt(1)]: { '0xb16a19de': wordOf(DAI) }, [tokenAt(2)]: { '0x38d52e0f': wordOf(DAI), '0x07a2d13a': word }, [tokenAt(3)]: { '0x0902f1ac': '0x' + word.slice(2).repeat(3) },
      [tokenAt(4)]: { '0x6f307dc3': wordOf(DAI) }, [tokenAt(5)]: { '0xc55dae63': wordOf(DAI) } };
    const liquid = { [tokenAt(6)]: { '0x38d52e0f': wordOf(DAI) } /* asset() alone is not a vault */, [tokenAt(7)]: { '0xb16a19de': '0x' + '0'.repeat(64) } };
    const tokens = Object.fromEntries(Object.entries({ ...receipts, ...liquid }).map(([address, answers]) => [address, { decimals: 18, symbol: 'R', answers }]));
    const broken = tokenAt(8), found = (await discover({ evm: { base: { balances: Object.fromEntries([...Object.keys(tokens), broken].map(address => [address, 1n])), tokens: { ...tokens, [broken]: { symbol: 'NFT' } } } } },
      { indexer: async () => listing(...Object.keys(tokens), broken) })).of('base');
    const kinds = Object.fromEntries(found.tokens.map(token => [token.address, token.kind]));
    for (const address of Object.keys(receipts)) expect(kinds[address], address).toBe('RECEIPT');
    for (const address of Object.keys(liquid)) expect(kinds[address], address).toBe('LIQUID');
    expect(found.tokens.find(token => token.address === broken)).toMatchObject({ displayUnits: null, unavailableCode: 'TOKEN_DECIMALS_UNREADABLE', suspicious: true });
  });
});

describe('Solana discovery', () => {
  it('names the mints already read outside the verified list, and leaves position certificates and other NFTs out', async () => {
    const plain = mintAt(20), token2022 = mintAt(21), nft = mintAt(22), one = mintAt(23), nameless = mintAt(24), impostor = mintAt(25), log: RpcCall[] = [];
    const { read, of } = await discover({ log, solana: { lamports: 5n, mints: { [SOLANA_USDC]: { amount: 1n, decimals: 6 }, [plain]: { amount: 700n, decimals: 2, symbol: 'PLAIN', name: 'Plain Coin' },
      [token2022]: { amount: 9n, decimals: 1, token2022: true, symbol: 'T22' }, [nft]: { amount: 1n, decimals: 0, supply: 1n }, [one]: { amount: 1n, decimals: 0, supply: 900n }, [nameless]: { amount: 5n, decimals: 0, supply: 100n },
      [impostor]: { amount: 5n, decimals: 3, symbol: 'PLAIN', name: 'Copy', foreignMetadata: true } } } }, {}, 'solana');
    const short = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
    expect(of('solana')).toMatchObject({ status: 'COMPLETE', code: null });
    expect(of('solana').tokens.map(token => [token.address, token.symbol, token.name, token.decimals, token.units, token.source, token.kind])).toEqual([
      [plain, 'PLAIN', 'Plain Coin', 2, '700', 'ONCHAIN_ACCOUNTS', 'LIQUID'], [nameless, short(nameless), null, 0, '5', 'ONCHAIN_ACCOUNTS', 'LIQUID'],
      // Its metadata account describes another mint: never taken as its name.
      [impostor, short(impostor), null, 3, '5', 'ONCHAIN_ACCOUNTS', 'LIQUID'], [token2022, 'T22', null, 1, '9', 'ONCHAIN_ACCOUNTS', 'LIQUID']]);
    // The wallet snapshot keeps its count and its verified holdings only; the token accounts were not listed a second time.
    expect(read.unlisted).toBe(6);
    expect(read.holdings.map(holding => holding.address)).toEqual([null, SOLANA_USDC]);
    expect(log.filter(call => call.method === 'getTokenAccountsByOwner')).toHaveLength(2);
  });
  it('asks nothing for a wallet with nothing outside the list, and is unavailable where the list itself was', async () => {
    const log: RpcCall[] = [], { of } = await discover({ log, solana: { lamports: 5n, mints: { [SOLANA_USDC]: { amount: 1n, decimals: 6 } } } }, {}, 'solana');
    expect(of('solana')).toEqual({ networkId: 'solana', status: 'COMPLETE', code: null, observedAt: CHAIN_NOW.toISOString(), tokens: [] });
    expect(log.filter(call => call.method === 'getMultipleAccounts')).toHaveLength(1);
    const wired = { ...worldSeams({ solana: { lamports: 5n, mints: { [mintAt(20)]: { amount: 700n, decimals: 2 } } } }), solanaCatalog: async () => { throw new Error('DOWN'); } };
    const read = await readWalletPortfolio({ evm: null, solana: SOLANA_WALLET }, {}, wired);
    expect((await discoverWalletTokens(read, {}, { wallet: wired }))[0]).toMatchObject({ status: 'UNAVAILABLE', code: 'SOLANA_TOKEN_CATALOG_UNAVAILABLE', tokens: [] });
  });
});

describe('untrusted token text', () => {
  it('strips control, invisible and bidirectional characters and bounds what is left', () => {
    expect(tokenText('  US\u200bDC\u202e \n\t coin\u0000 ', 16)).toBe('USDC coin');
    expect(tokenText('x'.repeat(5_000), 16)).toBe('x'.repeat(15) + '…');
    expect(tokenText('\u200b\u202e\ud800\u3164\ufe0f\u{e0041}', 16)).toBeNull();
    expect(tokenText(undefined, 16)).toBeNull();
  });
  it('marks links, claims and copied symbols, whatever alphabet they are written in, and not an ordinary name', () => {
    const catalog = new Set(['VIRTUAL']);
    for (const [symbol, name] of [['claim-usdc.xyz', null], ['ABC', 'Visit https://abc.io'], ['ABC', 't.me/abc'], ['REWARD', 'Free airdrop'], ['USDC', 'USD Coin'], ['U\u0405DC', null], ['$USDC', null], ['U$DC', null],
      ['\u0415\u0422\u041d', null], ['USD₮', null], ['Virtual', null]] as const) expect(suspiciousToken(symbol, name, catalog), String(symbol)).toBe(true);
    for (const [symbol, name] of [['USDC.e', 'Bridged USDC'], ['PEPE', 'Pepe'], ['wstUSR', 'Wrapped stUSR'], [null, null], ['v2.0', 'Version 2.0 token']] as const) expect(suspiciousToken(symbol, name, catalog), String(symbol)).toBe(false);
  });
  it('reads ABI strings and legacy bytes32 names, and nothing malformed', () => {
    expect(decodeTokenString(abiString('Maker'))).toBe('Maker');
    expect(decodeTokenString('0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0'))).toBe('MKR');
    for (const bad of [null, '0x', '0x1', '0x' + 'ff'.repeat(64), abiString('x'.repeat(300)), '0x' + 'ff'.repeat(32)]) expect(decodeTokenString(bad)).toBeNull();
  });
});

describe('the Alchemy transport', () => {
  const signal = new AbortController().signal, KEY = 'fixture-key-never-real';
  it('asks one fixed host with the key in a header only, and answers closed codes', async () => {
    expect(alchemyTokenIndexer({})).toBeNull();
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ jsonrpc: '2.0', id: 1, result: listing(NEW) }));
    const indexer = alchemyTokenIndexer({ GRYLOO_ALCHEMY_API_KEY: KEY }, fetcher)!;
    expect(await indexer('arbitrum-one', EVM_WALLET, 'page', signal)).toEqual(listing(NEW));
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://arb-mainnet.g.alchemy.com/v2');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store', headers: { authorization: `Bearer ${KEY}` } });
    expect(JSON.parse(String(init!.body))).toEqual({ jsonrpc: '2.0', id: 1, method: 'alchemy_getTokenBalances', params: [EVM_WALLET, 'erc20', { maxCount: 100, pageKey: 'page' }] });
    expect(String(init!.body)).not.toContain(KEY);
    const answers = (response: Response) => alchemyTokenIndexer({ GRYLOO_ALCHEMY_API_KEY: KEY }, async () => response)!('base', EVM_WALLET, null, signal);
    await expect(answers(new Response('', { status: 429 }))).rejects.toThrow('DISCOVERY_PROVIDER_RATE_LIMITED');
    await expect(answers(new Response('<html>', { headers: { 'content-type': 'text/html' } }))).rejects.toThrow('DISCOVERY_PROVIDER_INVALID');
    await expect(answers(Response.json({ error: { message: `bad key ${KEY}` } }))).rejects.toThrow(/^DISCOVERY_PROVIDER_UNAVAILABLE$/);
    await expect(answers(new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '3000000' } }))).rejects.toThrow('DISCOVERY_PROVIDER_RESPONSE_TOO_LARGE');
  });
});
