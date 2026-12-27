// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012): the one Jupiter instruction an automation wallet may sign, `route_v2`, as Jupiter publishes it.
 *
 * Source: the Anchor IDL (spec 0.1.0) in the program's own on-chain IDL account C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa of JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4, read on 2026-12-27.
 * Two things were cut, neither of which can widen what it admits: the other instructions, and the venues after `MeteoraDlmmSwapV2` in `Swap`. The routes asked for are limited to
 * `JUPITER_VENUES`, which are all before it. A route through a later venue cannot be decoded, so no condition on it holds and it is refused.
 */
export const JUPITER_VENUES = 'Whirlpool,Raydium CLMM,Raydium CP,Meteora DLMM';
const SWAP = { kind: 'enum', variants: [
    { name: 'Saber' }, { name: 'SaberAddDecimalsDeposit' }, { name: 'SaberAddDecimalsWithdraw' }, { name: 'TokenSwap' }, { name: 'Sencha' }, { name: 'Step' }, { name: 'Cropper' },
    { name: 'Raydium' }, { name: 'Crema', fields: [{ name: 'a_to_b', type: 'bool' }] }, { name: 'Lifinity' }, { name: 'Mercurial' }, { name: 'Cykura' },
    { name: 'Serum', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] }, { name: 'MarinadeDeposit' }, { name: 'MarinadeUnstake' },
    { name: 'Aldrin', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] }, { name: 'AldrinV2', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] },
    { name: 'Whirlpool', fields: [{ name: 'a_to_b', type: 'bool' }] }, { name: 'Invariant', fields: [{ name: 'x_to_y', type: 'bool' }] }, { name: 'Meteora' }, { name: 'GooseFX' },
    { name: 'DeltaFi', fields: [{ name: 'stable', type: 'bool' }] }, { name: 'Balansol' }, { name: 'MarcoPolo', fields: [{ name: 'x_to_y', type: 'bool' }] },
    { name: 'Dradex', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] }, { name: 'LifinityV2' }, { name: 'RaydiumClmm' },
    { name: 'Openbook', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] }, { name: 'Phoenix', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] },
    { name: 'Symmetry', fields: [{ name: 'from_token_id', type: 'u64' }, { name: 'to_token_id', type: 'u64' }] }, { name: 'TokenSwapV2' }, { name: 'HeliumTreasuryManagementRedeemV0' },
    { name: 'StakeDexStakeWrappedSol' }, { name: 'StakeDexSwapViaStake', fields: [{ name: 'bridge_stake_seed', type: 'u32' }] }, { name: 'GooseFXV2' }, { name: 'Perps' },
    { name: 'PerpsAddLiquidity' }, { name: 'PerpsRemoveLiquidity' }, { name: 'MeteoraDlmm' }, { name: 'OpenBookV2', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] },
    { name: 'RaydiumClmmV2' }, { name: 'StakeDexPrefundWithdrawStakeAndDepositStake', fields: [{ name: 'bridge_stake_seed', type: 'u32' }] },
    { name: 'Clone', fields: [{ name: 'pool_index', type: 'u8' }, { name: 'quantity_is_input', type: 'bool' }, { name: 'quantity_is_collateral', type: 'bool' }] },
    { name: 'SanctumS', fields: [{ name: 'src_lst_value_calc_accs', type: 'u8' }, { name: 'dst_lst_value_calc_accs', type: 'u8' }, { name: 'src_lst_index', type: 'u32' }, { name: 'dst_lst_index', type: 'u32' }] },
    { name: 'SanctumSAddLiquidity', fields: [{ name: 'lst_value_calc_accs', type: 'u8' }, { name: 'lst_index', type: 'u32' }] },
    { name: 'SanctumSRemoveLiquidity', fields: [{ name: 'lst_value_calc_accs', type: 'u8' }, { name: 'lst_index', type: 'u32' }] }, { name: 'RaydiumCP' },
    { name: 'WhirlpoolSwapV2', fields: [{ name: 'a_to_b', type: 'bool' }, { name: 'remaining_accounts_info', type: { option: { defined: { name: 'RemainingAccountsInfo' } } } }] },
    { name: 'OneIntro' }, { name: 'PumpWrappedBuy' }, { name: 'PumpWrappedSell' }, { name: 'PerpsV2' }, { name: 'PerpsV2AddLiquidity' }, { name: 'PerpsV2RemoveLiquidity' },
    { name: 'MoonshotWrappedBuy' }, { name: 'MoonshotWrappedSell' }, { name: 'StabbleStableSwap' }, { name: 'StabbleWeightedSwap' }, { name: 'Obric', fields: [{ name: 'x_to_y', type: 'bool' }] },
    { name: 'FoxBuyFromEstimatedCost' }, { name: 'FoxClaimPartial', fields: [{ name: 'is_y', type: 'bool' }] }, { name: 'SolFi', fields: [{ name: 'is_quote_to_base', type: 'bool' }] },
    { name: 'SolayerDelegateNoInit' }, { name: 'SolayerUndelegateNoInit' }, { name: 'TokenMill', fields: [{ name: 'side', type: { defined: { name: 'Side' } } }] }, { name: 'DaosFunBuy' },
    { name: 'DaosFunSell' }, { name: 'ZeroFi' }, { name: 'StakeDexWithdrawWrappedSol' }, { name: 'VirtualsBuy' }, { name: 'VirtualsSell' },
    { name: 'Perena', fields: [{ name: 'in_index', type: 'u8' }, { name: 'out_index', type: 'u8' }] }, { name: 'PumpSwapBuy' }, { name: 'PumpSwapSell' }, { name: 'Gamma' },
    { name: 'MeteoraDlmmSwapV2', fields: [{ name: 'remaining_accounts_info', type: { defined: { name: 'RemainingAccountsInfo' } } }] }
  ] };
export const JUPITER_ROUTE_IDL = {
  instructions: [{ name: 'route_v2', discriminator: [187, 100, 250, 204, 49, 196, 175, 20],
    accounts: [{ name: 'user_transfer_authority' }, { name: 'user_source_token_account' }, { name: 'user_destination_token_account' }, { name: 'source_mint' }, { name: 'destination_mint' }, { name: 'source_token_program' }, { name: 'destination_token_program' }, { name: 'destination_token_account' }, { name: 'event_authority' }, { name: 'program' }],
    args: [{ name: 'in_amount', type: 'u64' }, { name: 'quoted_out_amount', type: 'u64' }, { name: 'slippage_bps', type: 'u16' }, { name: 'platform_fee_bps', type: 'u16' }, { name: 'positive_slippage_bps', type: 'u16' }, { name: 'route_plan', type: { vec: { defined: { name: 'RoutePlanStepV2' } } } }] }],
  types: [
    { name: 'Swap', type: SWAP },
    { name: 'RoutePlanStepV2', type: { kind: 'struct', fields: [{ name: 'swap', type: { defined: { name: 'Swap' } } }, { name: 'bps', type: 'u16' }, { name: 'input_index', type: 'u8' }, { name: 'output_index', type: 'u8' }] } },
    { name: 'Side', type: { kind: 'enum', variants: [{ name: 'Bid' }, { name: 'Ask' }] } },
    { name: 'RemainingAccountsInfo', type: { kind: 'struct', fields: [{ name: 'slices', type: { vec: { defined: { name: 'RemainingAccountsSlice' } } } }] } },
    { name: 'RemainingAccountsSlice', type: { kind: 'struct', fields: [{ name: 'accounts_type', type: 'u8' }, { name: 'length', type: 'u8' }] } },
  ],
};
