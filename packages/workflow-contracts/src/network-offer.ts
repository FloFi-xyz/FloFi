// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-AVALANCHE-001: whether this build registers Avalanche C-Chain at all. Off by default. Every registry reads this one value, so a build without it has exactly the networks, profiles,
 * capability rows, schemas, menus and chat names it had before, and a workflow that names the chain is refused as one nobody knows.
 *
 * `NEXT_PUBLIC_FLOFI_AVALANCHE=on` is read when the code loads: Next.js writes it into the browser's code at build time, and the API and the worker read it from their own environment, so the three need
 * the same value. It only makes the network known. Reads and Review still need `GRYLOO_AVALANCHE_MAINNET=live`, and a signature also needs `GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`.
 *
 * To switch the network off again, close the owner's gate, wait until no run is open, then close the reads. Leave this on once the network was used: a stored bridge to it is not readable without it.
 */
export const AVALANCHE_REGISTERED: boolean = process.env.NEXT_PUBLIC_FLOFI_AVALANCHE === 'on';
/** `value` where the network is registered, and nothing where it is not. For the lists. */
export const whereAvalanche = <T>(...value: readonly T[]): readonly T[] => AVALANCHE_REGISTERED ? value : [];
