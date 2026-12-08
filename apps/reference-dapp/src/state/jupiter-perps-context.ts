// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext, useContext } from 'react';
import type { JupiterPerpsPositionsRead, JupiterPerpsRecord } from '../server/jupiter-perps-service';
import type { SolanaWalletChain } from '../wallet/solana-wallet';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps store's shape and context, apart from its provider (`jupiter-perps-store.tsx`) so a
 * reader of the store (the conversation) does not load the wallet modules the provider needs.
 */
export type JupiterPerpsStore = { record: JupiterPerpsRecord | null; owner: string | null; network: 'Solana'; walletChain: SolanaWalletChain;
  busy: boolean; error: string | null; retired: boolean; recovered: boolean; signing: boolean;
  /** Whether this deployment's answer about the flow (`info`) has arrived; until then its availability is unknown, never "not available". */
  availabilityKnown: boolean;
  /** The flow is on: positions, Simulate and Review (all read-only) are served. */
  available: boolean;
  /** Real-funds owner execution is enabled by the deployment (its explicit owner approval). */
  executionEnabled: boolean;
  /** A submit of the current run was attempted from this page but its answer never arrived: only Observe is offered until the record answers. */
  submitAttempted: boolean;
  /** The owner's open positions as the protocol reports them now (read-only), or a closed refusal code thrown. */
  positions(): Promise<JupiterPerpsPositionsRead>;
  connect(): Promise<void>; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void>; observe(): Promise<void> };
export const JupiterPerpsContext = createContext<JupiterPerpsStore | null>(null);
export function useJupiterPerps(): JupiterPerpsStore { const value = useContext(JupiterPerpsContext); if (!value) throw new Error('JUPITER_PERPS_PROVIDER_MISSING'); return value; }
/** The store, or null outside its provider (shared hooks that must also run in harnesses without it). */
export function useOptionalJupiterPerps(): JupiterPerpsStore | null { return useContext(JupiterPerpsContext); }
