# Instrument servicing

The servicing SDK extends the issuer flow with checkpoints, funded distributions, weighted voting, commit–reveal voting, vesting grants, tracked redemption, and maturity repayment. The public APIs are exported by the off-chain package. All begin with an instrument registered in a known CIP-113 deployment.

| Workflow | Create | Use |
| --- | --- | --- |
| Ownership checkpoint | Attach a checkpoint publishing authority through an authorized instrument Settings transaction. | Publish a one-shot record with the confirmed block hash, record time, and sorted holder balances. An authorized issuer or its operator supplies the historical UTxO data. Any later publication uses a distinct seed. |
| Dividend or coupon | Choose a checkpoint, ADA or a native payment asset, total amount, deadline, excluded holders, optional withholding rates, and reclaim destinations. Deposit the full amount at creation. | Each holder claims their weighted share once. The contract pays net proceeds and withholding in the same transaction. After the deadline, the issuer reclaims unclaimed proceeds and rounding dust. |
| Weighted vote | Select a checkpoint, a proposal hash, number of choices, and voting dates. | The holder signs a ballot and receives weight from the checkpoint. Anyone can close the ballot after its deadline and read the final on-chain tally. |
| Commit–reveal vote | Configure a separate reveal deadline on a checkpoint ballot. | The holder commits a hash bound to the poll, holder, choice, and a private 32-byte salt. They reveal during the second window. The contract verifies the commitment and tallies revealed votes only. |
| Vesting escrow | Attach the grant using an authorized Settings transaction. Set the amount, beneficiary, reserve, start, cliff, end, and revocability. Fund the grant’s CIP-113 escrow with one matching token holding. | The beneficiary withdraws vested units. The issuer can revoke a revocable grant, paying all vested units still due and returning unvested units to the reserve in the same transaction. |
| Tracked redemption | Create an issuer with the `0.3.0` redemption profile, initialize its state before minting, and publish its reference script once. | A holder signs a transaction that burns units under the instrument’s own policy, returns any unburned units, and advances the retirement count. A relayer can fund and submit the transaction with the holder’s witness. |
| Maturity repayment | Include a maturity date, native payment asset, and principal per unit in the redemption profile. Fund the reserve for the full initial supply before issuance. | At maturity, a redemption burns the presented units and atomically pays principal from the reserve. The authenticated state records cumulative retired units and holds the balance due on outstanding units. |

## Checkpoint trust and authority

The Preprod workspace resolves the supplied block hash through its Preprod provider and uses the confirmed block timestamp as the record time. It requires issuer-attested holder balances and rejects duplicate holder credentials. The same attestation can support funded distributions and weighted votes.

The publisher is approved by the existing instrument’s Settings validator. Each immutable record identifies the instrument, publisher and signed block reference. `checkpointHoldings` aggregates supplied CIP-113 outputs by key stake credential, rejects duplicate UTxOs, and supports exclusions. The indexer or archival process supplies a complete historical UTxO set for the selected block. The on-chain mint validates the publisher, time, unique sorted holders and positive weights. Completeness and correspondence with past ledger state are the publisher’s responsibility. The current bounded record supports 64 key holders. Script-controlled inventory is outside the key-holder aggregation.

For scheduled record dates, an operator obtains the historical block and publishes with a validity interval at or after the record date. The SDK accepts past record times so publication can follow confirmation. It leaves scheduling and historical indexer selection to the operator.

## State and transaction invariants

- Distributions and votes bind to a specific checkpoint NFT. Ownership changes after its record date leave its weights intact.
- Distribution shares round down in the native payment unit. Receipt datums identify the input state and payout type, so one output cannot cover two claims from distinct states. Withholding floors independently in the same unit.
- Distributions reserve ADA for the state output separately from their distributable value. ADA distributions retain their state deposit through claims and reclaim; native-asset distributions also include an ADA state deposit. Each nonzero ADA payout must cover the ledger minimum for its receipt output.
- Withdrawal approvals for vesting require the grant state to be spent. Release uses the lower validity bound to avoid early unlocks. Revocation uses the upper validity bound so an issuer cannot use a backdated lower bound to reduce vested entitlements.
- Redemption is an opt-in issuer profile. Existing registered issuance credentials and their script hashes remain in place. Paid maturity terms are immutable, and their funded reserve caps cash withdrawals to the principal of units actually burned. Transfer and ownership checks still run for CIP-113 holdings in the burn transaction.
- Before issuance, the issuer can recover the funded reserve by consuming the unused issuance seed and burning the reserve NFT in the same transaction. Cancelling makes that instrument impossible to issue.
- A dedicated reference output keeps burn transactions within the ledger’s size limit. The ledger sets the ADA deposit for publishing it. This separate output remains available to holders independently of the mutable reserve state.
- Every mutable workflow has a unique state NFT. Funding, state updates and payouts compose in one transaction. Clients refresh state UTxOs after a competing update. Existence and authority come from state assets, while wallet keys provide holder and issuer signatures.

## Verification

Run `just build`, `just test-on-chain`, and `just -f devnet/Justfile test-servicing`. The servicing suite uses a local native asset as mock USDCx. Use the SDK’s creation and action builders for browser or server integration. Live Preprod execution and browser submission remain separate from the local validation.

The Yaci test recorded a checkpoint, used it for both voting modes, released and revoked a vesting grant, paid a native dividend with withholding, and reclaimed the unclaimed balance. It also paid and reclaimed an ADA distribution while preserving the state deposit, burned five instrument units for ten mock USDCx at maturity, and recovered the reserve for a cancelled unissued instrument.
