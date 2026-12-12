# USD-tiered USDCx offering

The issuer attaches an offering to a registered CIP-113 instrument by minting an offering NFT. The attachment transaction carries the authentic registry node and an authorized instrument Settings action. The NFT identifies the offering state. Its script parameters commit to the instrument, administrator, payout address, reserve holder, payment asset, window, tiers and investor limits.

The issuer approves the offering's stake script, reserve and investors through instrument eligibility. The sale holds pre-issued CIP-113 inventory under the sale script credential. Activation proves that inventory covers the tier caps. The administrator can pause, resume, maintain the list of accredited holder keys and finalize the sale. Finalization returns unsold inventory to the configured reserve. The closed state preserves accounting and cannot reopen.

Each purchase spends the active offering state and its inventory UTxO. The validator calculates the exact USDCx cost across consecutive tiers and checks the purchase window and buyer's maximum cost. A buyer's cumulative investment must reach the minimum, and non-accredited investors have a cumulative USDCx cap. The buyer signs with the stake key receiving the instrument. Payment, delivery, remaining inventory and the new accounting state settle atomically. The CIP-113 rules still govern delivery. The treasury receipt identifies the specific state input and can satisfy only its purchase.

Prices use the smallest units of USDCx per smallest unit of the issuer's asset. One USDCx is represented by 1,000,000 units. This offering accepts a single configured stablecoin and performs no oracle conversion. State supports up to 16 tiers and 64 distinct buyers. Deployers budget enough ADA for the state datum and provide fee funding and collateral separately. The shared state serializes purchases. Clients refresh both state and inventory before submitting again.

## Create and run an offering

1. **Prepare and register the instrument.** Call `prepareIssuerInstrument` and register it with the selected CIP-113 core. Reserve one wallet UTxO each for instrument Settings, initial issuance and offering attachment. Keep spending those seeds separate from ordinary funding selection.
2. **Choose sale terms.** Call `prepareUsdcxOffering` with the instrument, a seed, the sale administrator's payment key hash, the reserve holder's stake key hash, the issuer treasury's payment address, a start and end time, and the tiers. Set `payment` to `"preprod"` or `"mainnet"` for the corresponding official USDCx asset. `quoteUsdcxPurchase` prices a quantity from the latest on-chain sold count.
3. **Attach the module.** Submit `attachUsdcxOfferingParts` with the authentic instrument registry node in the same transaction as the Settings `launchParts` or `proposeParts`. Include the returned `sale.escrow` credential, eligible buyers and reserve holder in Settings. For an existing instrument, apply the eligibility proposal after its configured delay. If the sale stake credential already exists, pass `registerStake: false` in the attachment options.
4. **Fund and activate.** Mint the required number of instrument units using `issueInitialParts` and allocate them to `sale.escrow`. For an instrument with existing supply, transfer its eligible holdings to the escrow using the issuer SDK. Activate with `manageUsdcxOfferingParts` once a single escrow UTxO holds exactly the sum of tier capacities. The issuance fee, when configured, goes to the platform treasury at the initial mint. USDCx sale proceeds go to the issuer treasury.
5. **Sell.** Fetch the offering NFT, escrow UTxO, registry node and active Settings. Call `buyUsdcxOfferingParts` with the buyer's stake key, quantity and maximum USDCx cost. The buyer funds fees and min-ADA and signs with the payment and beneficiary stake keys. For example, 12 units across a 10-unit tier at 1 USDCx and a 10-unit tier at 2 USDCx cost 14 USDCx.
6. **Manage and close.** Use `manageUsdcxOfferingParts` to pause, resume or change accreditation. Once sold out or after the deadline, use `finalizeUsdcxOfferingParts` to close and return unsold tokens to the reserve. The same function can recover later deposits sent to a finalized sale. Keep the escrow and reserve eligible until recovery is complete.

The state output preserves its ADA deposit across transitions. Set `lovelace` at attachment or `stateLovelace` on purchases and finalization to fund larger datums. The current SDK builds the full workflow. Browser transaction wiring and a public-testnet run are pending.

## Asset identity

Both production profile constants are checked against the fingerprints published by Circle. The Yaci test uses a local payment policy with the same asset name and precision. [Circle USDCx announcement](https://www.circle.com/blog/usdcx-on-cardano-now-available-via-circle-xreserve)

## Verification

Run `just build` and `just -f devnet/Justfile test-issuer`. The offering test rejects attachment without the instrument's Settings authorization and evaluates a purchase with the USDCx payment omitted. The confirmed flow activates, pauses, resumes, accredits a buyer, sells 13 units over two purchases for 16 mock USDCx, and returns 7 units to the reserve on finalization.
