# Architecture decisions

## 1. Issuance toolkit with independent implementations

An instrument is identified by its network, policy ID and asset name. The SDK exposes transaction parts to issuers, markets and other consumers. It does not own wallets or decide eligible counterparties. Application-specific quotes use the same transfer rules as ordinary ownership changes.

## 2. CIP-113 as the custody and registry layer

Reuse a separately deployed CIP-113 core. Its registry binds a policy to module credentials and its holding script ties ownership to the stake credential. A fresh instrument sets its rule versions at registration. Its SDK derives script identities from the blueprint and checks the authenticated registry node before building issuance or transfer. The issuance validator checks the transfer and disabled credentials at registration and issuance, so the registered policy and its rule composition stay connected on-chain.

The first release uses one fixed-supply issuance and a one-shot wallet output; deployments reserve separate outputs for issuance and Settings. Use a deny-all module for the third-party path and the standard disabled credential for unfracking. Introducing a privileged transfer path later requires a new, reviewed authorization policy.

## 3. Authenticated issuer configuration using IOG Settings

Adapt the v0.2.0 Settings predicates to require typed instrument configuration and disable destructive settings closure. The issuer controls proposer and applier credentials at deployment. Transfers read active state by reference. An allowlist bounded to 64 credentials makes the first implementation independently testable. A production-sized membership structure is a separate design decision and needs execution-budget measurements.

## 4. Separate rule composition from policy updates

The factory parameterizes the transfer script with whether to enforce eligibility and a start time. Configuration updates change the current allowlist, terms commitment or start time without swapping script code. Issuance independently checks recipient eligibility and the fixed quantity. Every instrument has an independent Settings identity and one-shot issuance reference.

## 5. Atomic settlement in the integrator

The reference SDK takes an exact input UTxO, recipient stake credential and validity window. Settlement adds a seller payment output and uses the buyer as fee payer. The holder and buyer review and sign the same transaction body. The transfer script supplies custody and eligibility checks. The wallet signatures and ledger provide atomic delivery-versus-payment for the transaction the parties approve.

## 6. Verification boundary

The devnet fixture writes a public CIP-113 deployment manifest containing the exact applied scripts and reference UTxOs. SDK tests consume that manifest and the toolkit blueprint without importing source from either producing component. The manifest is valid on the chain that produced it. The reference app exposes the operation catalogue and disables transactions while the browser wallet adapter is pending.

The Yaci lifecycle passed with two independently registered issuers. The same buyer passed one issuer’s rules and failed the other’s. A pending proposal preserved the rejection until the issuer applied it after the delay. The final confirmed transaction delivered the asset to the buyer and paid 5 ADA to the seller. Run `just -f devnet/Justfile test-issuer` to reproduce the flow.

## 7. Version the economics at issuance

The original fee-free issuance validator retains its script identity. The fee-enabled version adds immutable treasury and price parameters to its own issuance script. The first successful mint and treasury payment share a transaction. The receipt datum identifies the issued policy, so a multi-instrument issuance transaction needs one qualifying payment output per policy. A confirmed receipt is verified against the transaction mint and the instrument's registered issuance rule. A payment output by itself provides no issuance evidence.

The fee profile is permissionless to deploy. Operators collecting revenue advertise a known factory profile and treasury address. Existing instruments retain their original terms and script credentials when an operator publishes a different fee schedule.

## 8. Add a dispatcher for the full module lifecycle

The parity design uses a dispatcher credential registered through CIP-113. Authenticated instrument state lists enabled module credentials and their parameters. A transfer supplies a claimed outcome for each active module. Each listed module must run in the transaction and independently validate its claimed result. The dispatcher rejects missing or duplicate outcomes and applies the instrument's freeze and outcome precedence. Attach, archive, restore, and removal actions use authenticated instrument administration. Existing policies whose registered transfer credential cannot change require a separate migration path.

## 9. Attach the offering to existing instrument custody

The offering uses its own one-shot state token and a CIP-113 script stake credential for escrow. The instrument's authenticated registry node binds the attachment to the correct Settings identity, and the Settings validator authorizes the attachment through a transaction it already controls. The offering can sell pre-issued inventory under an existing registered policy and preserve that instrument's policy ID and transfer rules.

The state token serializes purchases, so a single state transition fixes the tier position, running totals, investor contribution and new inventory balance together. The sale's withdrawal script requires consumption of this state token to authorize an escrow spend. Activation proves backing inventory is available by reference. The stored parameters fix tier caps, prices, payment asset, sale dates and treasury. A new set of terms uses a different offering identity.

## 10. Separate record-date rights from token custody

Checkpoints freeze the issuer-published voting and payout weights without consuming holder UTxOs or changing their transfer rules. This keeps distributions and both ballot styles compatible with existing issuances. Vesting instead needs programmable custody, and actual redemption needs authorization in the immutable issuance policy. The new issuer profile therefore owns its burn counter and repayment reserve. Prefunding backs principal before sale, and a pre-issuance unwind returns the reserve by consuming the issuance seed. [Servicing model](instrument-servicing.md)

## Upstream source

The Settings source under `on-chain/lib/settings/`, the core deployment fixture under `devnet/cip113/` and the Yaci transaction helpers under `off-chain/test-fixtures/` are adapted from [IOG ContractsLibrary v0.2.0](https://github.com/input-output-hk/contracts-library/tree/eb559f2e1267d5a6664d8832f7f3941a3fd016d5) under Apache-2.0. The SDK uses the corresponding `@contracts-library/meshjs` package. The protocol depends on the [Cardano Foundation’s CIP-113 design](https://cips.cardano.org/cip/CIP-0113).
