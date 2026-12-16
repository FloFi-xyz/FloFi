// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05): the token program of a Solana mint, as FloFi read it on chain (the mint account's owner), and what
 * that means for FloFi's existing Jupiter swap. The program is never inferred from a symbol, a name or a market data classification: it is only the
 * owner of the mint account read from Solana, and absent (null) when FloFi did not read it. Absent is NOT "unsupported": Simulate keeps its own
 * on-chain check (`verifyUnlistedMints`), which this never replaces or relaxes.
 *
 * The supported-program policy is unchanged: FloFi's Jupiter swap verifies classic SPL Token mints only; a Token-2022 mint is not executable.
 * Pure.
 */
export type MintProgram = 'SPL_TOKEN' | 'TOKEN_2022';
export const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

/** The program of a mint account owned by `owner`; null for any other owner (not a token mint FloFi classifies). */
export const mintProgramOfOwner = (owner: string): MintProgram | null =>
  owner === SPL_TOKEN_PROGRAM_ID ? 'SPL_TOKEN' : owner === TOKEN_2022_PROGRAM_ID ? 'TOKEN_2022' : null;
/** A value read back from stored conversation state or a server answer: one of the two programs, else null. */
export const mintProgram = (value: unknown): MintProgram | null => value === 'SPL_TOKEN' || value === 'TOKEN_2022' ? value : null;
/**
 * Whether FloFi's existing Jupiter swap can execute a Solana token of this program: true for classic SPL Token, false for Token-2022, null when
 * the program was not read (then nothing is concluded here and Simulate decides, as before).
 */
export const jupiterSwapsProgram = (program: MintProgram | null | undefined): boolean | null =>
  program === 'SPL_TOKEN' ? true : program === 'TOKEN_2022' ? false : null;
