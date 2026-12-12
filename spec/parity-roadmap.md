# Full issuer-platform parity

The release target is the behavior of the upstream EVM issuer platform at commit `6cf40b5b44399fdd8c9da04b3a6c38ee6049ccda`. The inventory comes from its `contracts/` tree. A feature reaches parity when a Cardano developer can perform the same issuer, investor, or operator action and the Cardano ledger enforces equivalent restrictions. Each feature needs a builder, documentation, and positive and negative transaction tests. The test suite covers callable behavior and authorization across multiple transactions. Cardano implementations can combine the responsibilities of upstream proxies, factories, storage contracts, and helper libraries.

## Transfer and eligibility modules

| Upstream implementation | Behavior to implement | Current coverage |
| --- | --- | --- |
| `GeneralTransferManager` | Per-investor send and receive dates, KYC expiration, defaults, per-action requirements for general transfer, issuance, and redemption, issuer settings, signed and batch KYC updates | Partial. The current rule supplies allowlist membership and an instrument-wide start time. |
| `CountTransferManager` | Maximum number of holders, including transitions when a balance first becomes positive or reaches zero | Pending. The 64-entry eligibility bound is an allowlist limit. |
| `PercentageTransferManager` | Maximum ownership concentration, excluded investors, and behavior on issuance | Pending. |
| `ManualApprovalTransferManager` | Sender/recipient-specific authorization with quantity, remaining allowance, and expiration | Pending. |
| `VolumeRestrictionTM` | Rolling transfer-volume limits, fixed and supply-relative limits, individual and default policies, daily limits, and exceptions | Pending. |
| `BlacklistTransferManager` | Named, time-bounded and recurring blacklists, with issuer-managed membership | Pending. Removing a holder from the v1 allowlist only covers the immediate deny case. |
| `LockUpTransferManager` | Named holder schedules that release transferable quantities over time | Pending. The start-time rule governs the instrument as a whole. |
| `KYCTransferManager` and `SignedTransferManager` | Experimental standalone KYC checks and signer-authorized transfers with expiration and replay protection | Pending. They are included in the parity inventory and will retain explicit experimental profiles. |
| `ScheduledCheckpoint` | Experimental scheduled snapshots triggered by token activity | Pending. This crosses transfer validation and checkpointing. |

The modular dispatcher must carry explicit `NA`, `VALID`, `INVALID`, and `FORCE_VALID` outcomes. A halted token rejects ordinary transfers. Otherwise, an authorized `FORCE_VALID` overrides an `INVALID`, an `INVALID` overrides ordinary `VALID`, and all `NA` fails. Aiken scripts independently validate the transaction, so the dispatcher needs authenticated results for every attached active module. Adding more boolean checks to the v1 transfer rule would change the upstream result semantics.

## Security token offerings

The USD-tiered workflow now has a USDCx profile with an authenticated offering lifecycle. Capped and Presale remain pending.

| Offering | Required behavior | Cardano design and acceptance checks |
| --- | --- | --- |
| **Capped** | Time window, fixed rate, maximum token sales, configured fundraising assets, treasury proceeds, investor and purchase accounting | A sale-state NFT authenticates the remaining cap. The transaction delivers the purchased quantity to an eligible investor and pays the treasury. Prove partial purchases, exact cap exhaustion, concurrent inputs, bad rates, late purchases, and wrong payment units. |
| **Presale** | Issuer-authorized single and batch allocations during the configured window, with accounting for consideration collected outside the contract | An issuer or delegated allocation credential consumes sale state and records accepted allocations. Prove batch accounting, expiry, duplicate-transaction rejection, and the distinction between recorded consideration and on-chain proceeds. |
| **USD-tiered** | Tier caps and USD-denominated prices, payment-asset conversion, discounted allocations, investor minimums and accreditation-based limits, slippage protection, finalization and reserve provisions | The USDCx profile implements tier pricing, cumulative investor limits, maximum cost, lifecycle controls and reserve return using pre-issued CIP-113 inventory. Support for additional payment assets, conversion oracles, and discounted allocations remains pending. |

## Platform contracts and asset servicing

| Upstream surface | Current coverage and remaining behaviors |
| --- | --- |
| Platform address, feature, and token registries | The SDK consumes a deployment manifest and verifies CIP-113 instrument identity. Add a token directory, ticker reservation, issuer registration workflows, feature flags, and authorized factory-version governance. |
| Module registry, factories, and module budgets | The SDK derives one rule composition per new instrument. The USDCx offering ships authenticated attachment, activation, pause, resume and finalization for its own module type. Generic module publication, lifecycle, migration, setup fees and budgets remain pending. |
| Token, data store, and token proxy | CIP-113 supplies custody and v1 supplies authenticated Settings and ordinary transfers. Add authorized multi-issuance, issuance freezes, transfer halts, instrument administration, partitions, granularity, scoped operators, preflight status codes, metadata, and opt-in migration. |
| Permissions and controller paths | Existing issuer, proposer, and applier credentials cover Settings and fixed supply. Add delegated per-module permissions and revocation, role rotation, multisig, controller transfer and redemption, and permanent controller renunciation. |
| Checkpoints and dividends | Issuer-attested record-date checkpoints and funded ADA and native-asset claims support exclusions, withholding, expiry and reclaim. Automated snapshot ingestion remains pending. |
| Transparent and commit/reveal voting | Both voting modes use fixed checkpoint weights, on-chain deadlines and recorded tallies. |
| Wallet and redemption | Instrument vesting supports release and revocation. The opt-in redemption profile tracks native burns and can pay maturity principal atomically from a reserve funded before issuance. Issuer-forced redemption remains pending. |
| Oracles and operations | Add data authorities for rates and stable assets, provenance, freshness, operator updates, and upgrade safety. Add production indexer queries, admin and investor interfaces, browser signing, public testnet evidence, and operational monitoring. |

## Delivery order

1. Build authenticated module publication and per-instrument lifecycle using the IOG ContractsLibrary Settings and upgradeability patterns. Verify permissions, registry integrity, supported versions, and which existing actions retain their rules across an upgrade.
2. Implement the common dispatcher and the general, blacklist, lockup, manual approval, count, percentage, and volume policies. Derive holder-count, concentration, and volume results from authenticated state. Include the experimental rules as separately identified modules.
3. Build the three offering workflows over a common authorization, inventory, payment and accounting model. Implement capped and presale first, then USD-tiered when rates, rounding, investor limits, and finalization can be tested across the full lifecycle.
4. Complete token administration, governance, asset servicing, public apps, and migration. Run on-chain and end-to-end tests for each supported behavior against the designated CIP-113 core. Benchmark contention and script budgets before selecting production limits.

## Revenue foundation

The fee-enabled `0.2.0` factory profile charges a fixed ADA fee **when initial issuance succeeds**. The policy commits to the treasury address and amount. The issuer's transaction pays that recipient and carries an inline receipt keyed by the issued policy ID. Registration alone carries no charge. A failed issuance cannot deliver a fee payment. The original `0.1.0` template remains reproducible and fee-free.

A toolkit operator can publish an official factory deployment with its configured treasury and fee and make those terms visible before signing. To reconcile collected fees, match the treasury receipt to the confirmed mint and its registered policy in the same transaction. Independent deployers can set their own terms and open-source users can use the fee-free profile. The ledger guarantees collection for the fee-enabled instruments registered with that policy. Adoption and revenue depend on use of the operator's deployment. This feature adds no revenue until paid instruments actually issue. The demo fee is test ADA and carries no price commitment.

When primary offering modules support multiple mints, store a one-time launch-fee receipt in the instrument or sale state. Charge at the first successful issuance and prevent duplicate collection on later purchases. Module setup fees and paid hosted services can build on the same platform. Secondary fees are a separate marketplace decision.

Measure paid launches, total fee receipts and direct cost per launch. The contribution from issuance fees is paid launches multiplied by the realized fee less the variable support and infrastructure costs for those launches. Use that measurement to set prices before publishing commercial terms.
