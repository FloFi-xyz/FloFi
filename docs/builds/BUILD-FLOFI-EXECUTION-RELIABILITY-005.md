# BUILD-FLOFI-EXECUTION-RELIABILITY-005

Base `11b5c787` after #409. The changes preserve ADR-0014, the wallet approval boundary, asset and refund validation, and the existing network and fee policies. There is no new chat operation. Chat and Canvas use the same swap preparation and sequence restoration. No hosted settings or funds were changed.

## P01 and P02 · Scheduled payments

On the base revision the API allowed a draft without a worker and disabled access to plans together with scheduling. New scheduling now depends on a live worker in the same tenant using the same key. The server checks availability again before releasing or accepting a new payment or deposit request. A worker pass that loses the RPC during a payment withdraws availability even if basic reads still work. The probe never sends a test payment. It cannot guarantee that the next send will succeed.

With scheduling off, the authenticated owner can still inspect plans and cancel. Removing stored signatures prevents later worker use. The owner signs the return to invalidate outstanding nonces and recover deposits. A submission already in flight still needs reconciliation. See [activation, shutdown and retention](../deploy/SCHEDULED-PAYMENTS.md). The PostgreSQL regressions use an isolated database, real transaction construction and test signatures, and a simulated Solana network.

## P03 · KAN-161 remains open

Ten Relay simulation refusals on 30 December, 16:11–16:15 UTC, correlated in three groups with two previously observed Base swaps. The amounts and timestamps support the link. The logs lack a direct conversation identifier and the original provider responses. The conversation metadata and ticket evidence do not establish the historical payload.

Fresh public read-only Relay quotes for Base ETH and WETH to Arbitrum WETH reproduced the refusal on the base revision. Both orders allowed a destination refund in native ETH. The recipient matched, the refund currency differed from the required WETH. Asking for an origin refund still returned the incompatible alternative. The two fixtures contain only public quote fields for a synthetic owner.

Discovery rejects the incompatible terms. A swap funding this corridor probes the bridge before offering a Review and retires a stale Review on refusal. A quote can change afterwards. A completed swap stays completed when the bridge must be reviewed again. Scripted three-step tests cover both inputs through restoration before Aave. Live delivery and a compatible executable quote remain unproven.

## P04 · KAN-126

The base revision accepted the source network without proving the refunded amount. Restoration now compares the original debit with the verified credit in atomic units of the same asset, bound to the owner, route and run. Partial, pending and unknown refunds keep their evidence and block release. An equal Router credit alone lacks proof of refund finality. A proven full refund permits a fresh simulation with current balance checks, Review and owner authorization. No prior transaction or receipt is rewritten. The refund cases use controlled records. Production settlement and live-model acceptance remain unverified.
