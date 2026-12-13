# Cardano RWA builders toolkit MVP v0.01 protocol specification

**Status.** The Preprod browser adapter verifies the shared CIP-113 core and prepares transactions for Eternl. It supports instrument registration, initial minting, eligibility proposals and application, holder transfers, and buyer-first settlement. Settlement drafts collect both witnesses over one body on the same workspace server before submission.

The toolkit uses CIP-113 to give real-world asset builders a reusable issuance and servicing lifecycle. A versioned factory creates an issuer-owned instrument, a registry makes its policy and rules discoverable, and modules enforce conditions on transactions. An independent marketplace can use the same public interfaces as the reference app. [GitBook architecture and trust boundaries](https://cardano-toolkit.gitbook.io/cardano-hackathon/architecture)

## 1. What carries over

| Reusable issuer primitive | Cardano implementation |
|---|---|
| Platform address book | Network deployment manifest for finding the CIP-113 core and supported toolkit versions. Anyone can publish a deployment manifest. |
| `SecurityTokenRegistry` and `STFactory` | A versioned Aiken and MeshJS factory deploys and registers one CIP-113 policy per instrument. An instrument descriptor tells apps how to resolve the registered policy, ownership rules, issuer configuration and disclosure documents. |
| `SecurityToken` proxy, balances and allowances | CIP-113 native-token UTxOs at the programmable holding script. The address’s stake credential identifies the holder. A transaction changes the holdings with the required witnesses. |
| `ModuleRegistry` and module factories | A versioned, public catalogue of module interfaces, parameters, proof formats and builders. The factory attaches an explicit module composition to the instrument at registration. |
| `GeneralTransferManager` | An eligibility module invoked by the instrument’s on-chain transfer logic. An optional instrument-wide transfer start time illustrates composing a second rule. |
| `GeneralPermissionManager` and `DataStore` | Issuer configuration in an authenticated UTxO, using adapted IOG ContractsLibrary Settings. Permission checks are specific to the instrument and action. Holder balances and documents have separate representations. |
| STO, checkpoint, dividend, voting, vesting and redemption modules | Instrument-specific contracts and SDK builders for [the tiered USDCx offering](usdcx-sto.md) and [servicing workflows](instrument-servicing.md). Each module has its own funding and accounting rules. |

## 2. System boundaries and authority

The browser adapter runs on localhost. It verifies wallet inputs against Preprod, prepares one unsigned transaction per step, and checks the wallet's witnesses before submitting the original transaction. The submission response returns the transaction hash for confirmation tracking. Instrument setup can prepare wallet outputs, register the rule credentials, launch Settings, and then register the instrument in the CIP-113 registry (referencing the live protocol parameters, issuance template, and live Settings UTxO while keeping the issuance seed reserved). Each step requires approval in Eternl. The adapter preserves public setup state so issuance can resolve the original seed and instrument terms.

- **Toolkit maintainer** publishes source, tagged factory versions, rule modules, SDK and compatibility documentation. A newly deployed issuer instance grants the maintainer no issuer authority by default.
- **Issuer** creates the instrument and chooses its supply, module composition, issuance credential and Settings roles at deployment. The demo uses key credentials. Role rotation, multisig and delegated script credentials are extensions.
- **Proposer and applier** use per-instrument Settings roles to propose and apply validated updates. An eligibility operator can propose eligibility changes. The issuer or its named applier confirms them after the configured delay. Proposals and applications use authenticated contract actions, not application accounts.
- **Holder and buyer** control their supported CIP-113 holding credentials and payment inputs. The reference sale uses both parties’ signatures over the same final transaction.
- **Marketplace or issuer app** imports the public SDK. Its index and any directory or quote service help discover assets and arrange trades. Validation uses the transaction, the registered scripts, and authenticated on-chain state.

## 3. On-chain design

### Issuance factory and discovery

The factory creates instrument Settings, derives the rule and issuance scripts in dependency order, resolves their hashes, and registers the policy and action credentials in the selected CIP-113 core. It uses an independently reserved, one-shot issuance input so initial issuance can occur only once. The ledger checks the configured minting authorization and fixed issuance quantity. An issuer can attach a [tiered USDCx offering](usdcx-sto.md) to sell pre-issued units from escrow.

The **CIP-113 registry entry** is authoritative for which scripts govern the instrument. The SDK emits a portable **instrument descriptor** with network and core deployment, policy ID, asset name, factory and module versions, parameters needed to reconstruct the expected script hashes, the Settings NFT and address, and pointers for terms documents. A directory can index descriptors. Integrators verify a descriptor against the registry and expected parameterized scripts, then check the terms document against its issuer-authorized hash in current Settings. A ticker is display metadata. The policy ID and asset name identify the asset on that network.

The factory derives the Settings identity first and uses it to parameterize transfer and issuance rules. It then applies the issuance rule credential to the CIP-113 mint template. The result identifies the asset policy without making the rule script depend on its own hash.

The fee-enabled factory profile fixes a recipient address and a positive lovelace fee when deriving the issuance rule. Initial issuance must create a payment output at that address with at least the fee and an inline receipt identifying the exact policy. Separate policies in a batch require separate receipts. Registry insertion alone leaves the fee unpaid. A dedicated factory version preserves the original fee-free issuance path and lets users verify fee terms from a portable descriptor.

### Module composition and configuration

The factory assembles known rule predicates into the instrument’s transfer entry point. Every selected mandatory predicate must pass for a change of ownership. The first catalogue has a recipient/sender eligibility rule and an optional instrument-wide transfer start time. The time rule is a demo-sized rule, not a port of individual vesting and lockup schedules. Module code is selected when the instrument is registered. The issuer can change permitted configuration values through Settings, while changing validator behavior is an explicit migration or later governed upgrade design.

The Settings UTxO carries the current typed configuration, authenticated by its expected NFT and script address. It holds the approved credentials, an instrument-terms hash, and any values the attached modules explicitly permit the issuer to change. A bounded list is sufficient to prove the first release. Keep the initial supply and issuance nonce anchored in the issuance policy. The application handles investor identity documents privately. Use the library’s proposal, delay, and application rules. Adapt the Settings contract to disable `Close` and `Burn` for active instruments so an operator cannot erase state that the token requires for future transfers. This adaptation must be tested in both spend and mint handlers. Larger eligibility sets can move to a separate authenticated store after benchmarking.

For v1 changes of ownership, check the eligible holders in the relevant inputs and outputs, the owner authorization supplied through CIP-113, the active configuration reference, and any configured time gate. Use the issuance path to validate initial recipients independently. For the first release, support holder-authorized transfers with key credentials. Explicitly disallow unconstrained third-party moves and alternative custody paths, including unsupported CIP-113 actions. A future controller, custody, redemption, or freeze module needs its own documented authorization and tests. An unconditional transfer override is a distinct feature with distinct authority.

## 4. End-to-end transactions

| Action | Inputs and authority | Result |
|---|---|---|
| Create instance | Issuer wallet, deployment seeds, and chosen module configuration | Authenticated Settings UTxO and reproducible script parameters. |
| Register asset | Issuer authorization, compatible CIP-113 registry inputs and exact module credentials | Registered policy with the selected rule and issuance logic. |
| Issue initial supply | Issuance authorization, distinct one-shot input, registered policy and active Settings reference | Exactly the configured supply at CIP-113 outputs for approved holders. |
| Update eligibility | Current Settings UTxO, authorized proposal, then authorized application after the delay | Replacement Settings output with the same identity and updated current rules. No change to balances or to script attachment. |
| Transfer | Holder-owned CIP-113 inputs, registry and Settings references, required witnesses, recipient holdings outputs | Ledger accepts the ownership change only when the registered rules pass. |
| Settle a reference sale | Same transfer inputs and checks, plus buyer’s payment inputs and both parties’ signatures over the same transaction | Payment to the seller, assets to the buyer, and any unsold token change to the seller’s programmable holding in one transaction. A stale asset or config reference requires rebuilding and collecting fresh signatures. |

An independent marketplace can negotiate a private quote and use the SDK to settle it. Quotes, order discovery, price negotiation and marketplace fees belong to the integrating application. The issuer’s transfer rules also apply to transfers constructed by other tools. The toolkit interface lets another developer build a marketplace without depending on the workspace’s server or UI.

## 5. Deliverables and validation

1. **On-chain package.** Publish Aiken templates for issuance and transfer logic, module examples, and the adapted IOG Settings integration. Export the CIP-57 blueprint to `blueprint/plutus.json`. Confirm the compatible CIP-113 core deployment and publish its configuration.
2. **MeshJS SDK.** Provide deployment, descriptor verification, registry lookup, eligibility updates, initial issuance, and transfer builders. Expose a settlement builder as a reference integration. Keep wallet signing and provider selection outside validator code. Follow the repo’s blueprint and `.env` boundaries.
3. **Reference app and independent consumer.** Demonstrate two issuers deployed from the same factory with different rule compositions. Show the same buyer accepted for one asset and rejected for the other. Use a standalone SDK example to settle an eligible trade without the reference frontend.
4. **Tests and release.** Use Aiken unit tests for wrong issuer, wrong module/Settings binding, ineligible recipient, missing owner authorization, repeat mint, early transfer and unsupported action paths. Use Yaci for deployment through settlement and for cross-issuer isolation. Run the required devnet path without skips, then prove the reference app on preprod. Publish the open-source license, pinned upstream versions, attributions and module-authoring instructions.

**Acceptance criterion.** A developer following the docs can create an issuer-controlled instrument, select supported rules, and build a different marketplace or application that transfers it through the public SDK. Two issuers can use the same toolkit without sharing authority or investor eligibility.

**Release work.** Verify browser wallet support on preprod and benchmark production-sized eligibility sets. A live RWA issuer defines the legal effect of token ownership and transfer independently of the toolkit.

## Sources

- [CIP-113 specification](https://cips.cardano.org/cip/CIP-0113) and [Cardano Foundation reference architecture](https://github.com/cardano-foundation/cip113-programmable-tokens/blob/main/documentation/02-ARCHITECTURE.md)
- [IOG ContractsLibrary Settings v0.2.0](https://github.com/input-output-hk/contracts-library/blob/v0.2.0/docs/settings/spec.md)
