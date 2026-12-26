// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P05): the only pages outside FloFi a reply of the chat may link to: where the publishers of FloFi's documents keep them (`knowledge/sources.ts`, `knowledge/notes.ts`).
 * FloFi writes these links itself, from the document a passage came from. A link a model writes is removed before (`withoutLinks`), and any other address is drawn as text. Pure: no import.
 */
/** A repository with the revision that is read. GitHub serves a commit of anybody's copy under the address of the original, so any other revision is somebody else's page. */
const REPOSITORIES = ['Uniswap/docs/blob/main', 'orca-so/whirlpools/blob/964f84d88e9cc5a72a254f4d4e20c95b61789445', 'raydium-io/raydium-clmm/blob/master', 'circlefin/stablecoin-evm/blob/master', 'bitcoin/bips/blob/master', 'aave-dao/aave-v3-origin/blob/86f4239f036fc63919038e353bdbc8d8121f8b4f',
  'Kamino-Finance/klend/blob/412225a7feb01dde9eca7bb282279b21228ae595', 'across-protocol/contracts/blob/1cf673d8df1b8c5d46a15953e598010987028b54'];
const PAGES: readonly string[] = ['https://ethereum.org/', 'https://eips.ethereum.org/EIPS/', 'https://solana.com/docs/', 'https://docs.chain.link/', ...REPOSITORIES.map(name => `https://github.com/${name}/`)];
/** A path of plain characters, escaped where it needs to be, with no query, no fragment and no step up. */
export const documentPage = (href: string): boolean => PAGES.some(page => href.startsWith(page) && /^(?:[A-Za-z0-9._~/-]|%[0-9A-F]{2})*$/.test(href.slice(page.length)) && !/(?:^|\/)\.\.?(?:\/|$)|%2E|%2F|%5C/i.test(href.slice(page.length)));
