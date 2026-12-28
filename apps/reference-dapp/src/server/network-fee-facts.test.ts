// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-005: what leaves the server about network fees: what is on, the gas prices that were answered in time, and nothing of a key, an address or an endpoint. */
import { describe, expect, it } from 'vitest';
import { readNetworkFeeFacts } from './network-fee-facts';

const KEY = '11111111111111111111111111111112', on = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453,eip155:42161', FLOFI_USER_FUNDED_RPC_8453: 'https://base.example.com/secret-path', FLOFI_USER_FUNDED_RPC_42161: 'https://arbitrum.example.com/secret-path',
  FLOFI_BUNDLER_RPC_8453: 'https://bundler.example.com/secret-path' };
describe('readNetworkFeeFacts', () => {
  it('with nothing switched on, nothing is offered and nothing is read', async () => {
    let reads = 0; const facts = await readNetworkFeeFacts({}, async () => { reads += 1; return '0x1'; }); expect(reads).toBe(0); expect(facts).toEqual({ gasPrice: {}, circle: [], kora: [], gasless: [], bridges: [] });
  });
  it('one read of each network, and Circle only where there is a bundler', async () => {
    const asked: string[] = [], facts = await readNetworkFeeFacts({ ...on, FLOFI_CIRCLE_USDC_GAS: 'enabled' }, async chain => { asked.push(chain); return '0x989680'; });
    expect(asked.toSorted()).toEqual(['eip155:42161', 'eip155:8453']); expect(facts).toMatchObject({ gasPrice: { 'eip155:8453': '10000000', 'eip155:42161': '10000000' }, circle: ['eip155:8453'] }); expect(facts.bridges).toContain('eip155:42161>eip155:8453');
  });
  it('a network that fails, answers something else or is late is left out, and the others are not', async () => {
    const answer = (other: () => Promise<unknown>) => readNetworkFeeFacts(on, chain => chain === 'eip155:8453' ? Promise.resolve('0x1') : other());
    for (const other of [() => Promise.reject(new Error('down')), () => Promise.resolve('0x0'), () => Promise.resolve(5), () => Promise.resolve('0x' + 'f'.repeat(40)), () => new Promise(() => {})]) expect((await answer(other)).gasPrice).toEqual({ 'eip155:8453': '1' });
  });
  it('no secret, address or endpoint is in it', async () => {
    const facts = await readNetworkFeeFacts({ ...on, FLOFI_KORA_TOKEN_GAS: 'enabled', FLOFI_PIMLICO_KORA_RPC_URL: 'https://api.pimlico.io/v1/mainnet/rpc?apikey=secret-key', FLOFI_KORA_SIGNER: KEY, FLOFI_KORA_PAYMENT_ADDRESS: KEY, FLOFI_ZEROX_GASLESS: 'enabled', FLOFI_ZEROX_API_KEY: 'secret-key-1' }, async () => '0x1');
    expect(JSON.stringify(facts)).not.toMatch(/secret|https?:|example|1{20}/);
  });
});
