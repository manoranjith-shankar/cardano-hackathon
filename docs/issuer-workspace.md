# Use the Cardano RWA builders toolkit MVP v0.01

Use the workspace to register an instrument, mint its initial supply, and manage sales and holder obligations. The [GitBook walkthrough](https://cardano-toolkit.gitbook.io/cardano-hackathon/quickstart) follows the same screens. The [architecture guide](https://cardano-toolkit.gitbook.io/cardano-hackathon/architecture) explains how the browser, wallet, SDK, and ledger interact.

## Where to try it

- **Preprod browser.** Transaction forms become available once a Preprod provider and compatible CIP-113 deployment are verified. The local server stores public setup details and finds instruments registered through that server. Wallet-signed public Preprod submissions remain to be verified end to end.
- **Local Yaci chain.** The automated issuer and servicing suites exercise the real validators with test accounts and a mock USDCx asset. The local browser route is read-only. Use the integration commands below to reproduce chain transactions.
- **Independent apps.** Use the [MeshJS SDK](../off-chain/ISSUER-SDK.md) to assemble transactions outside the browser workspace.

## Quickstart

### 1. Build and run the verified local protocol suites

From the repository root:

```sh
just build
just test-on-chain
just test-off-chain
just -f devnet/Justfile test-issuer
just -f devnet/Justfile test-servicing
```

- `just build` compiles Aiken validators into `blueprint/plutus.json`, bundles the blueprint into `off-chain/`, and builds the TypeScript SDK and React UI.
- `test-issuer` and `test-servicing` spin up an ephemeral Yaci DevKit chain, deploy the CIP-113 core, and execute the full issuer, offering, and servicing scenarios. On Windows, Yaci runs inside Ubuntu WSL via `devnet/scripts/devnet-runner.mjs`; see the [devnet guide](../devnet/README.md) for prerequisites.

### 2. Launch the browser workspace (`/preprod` exploration)

1. Copy [`off-chain/.env.preprod.example`](../off-chain/.env.preprod.example) to `off-chain/.env.preprod.local` and set a valid Preprod `DEMETER_API_KEY`.
2. From the repository root, start the reference server:

   ```sh
   just -f off-chain/Justfile dev
   ```

3. Open [http://localhost:4173/preprod](http://localhost:4173/preprod) or select **Cardano Preprod** in the network dropdown. If the server was already running before an update, restart it to load the new transaction handlers. To launch directly into Preprod, run `npm run ui -- --network preprod` from `off-chain/` and open [http://localhost:4174/preprod](http://localhost:4174/preprod).
4. Connect an Eternl browser wallet set to **Cardano Preprod** (`networkId === 0`), using a base-key `addr_test1...` address with a stake credential and spendable test ADA. (If the wallet lacks separate UTxOs for Settings seed, issuance seed, optional redemption seed, and collateral, the first setup step prepares those outputs automatically.)
5. Remember that **live Preprod Eternl wallet-signed submissions are unverified**—treat browser runs on Preprod as experimental until verified end-to-end.

For a demo, use a funded issuer wallet and an eligible holder wallet with test ADA. The buyer also needs Preprod USDCx.

- In **Offerings**, create the offering, apply the escrow eligibility proposal, then fund and activate the sale. Share the public terms with the buyer. During the sale window, the buyer loads those terms, requests a quote, and signs **Buy units**.
- In **Instrument servicing**, publish a checkpoint with the holders and balances you intend to use. Sign **Fund distribution** as issuer and retain the terms and seed shown in the transaction receipt. Once funding confirms, a holder included in the checkpoint signs **Claim share** before the deadline. The issuer can sign **Reclaim expired** after the deadline to recover the remainder.

### Two-account Preprod demo

1. Fund both Eternl accounts with test ADA and put official Preprod USDCx in account 1. Keep a separate ADA-only UTxO available in the issuer account for the offering seed, alongside funds for fees and collateral.
2. As issuer, create an eligibility-enabled instrument with a zero Settings delay and approve the issuer as a holder. Finish registration, refresh **Find an instrument → Owned instruments**, select it, and mint the initial supply to the issuer's approved holding. The picker lists instruments registered through this workspace that the connected account issued or holds, including issuer registrations awaiting mint.
3. Select the same instrument under **Offerings**, click **Fill test values**, and check that one issuer holding covers the total tier capacity. Create the offering and save its public terms. Under **Holder eligibility**, apply the offering's pending escrow/reserve proposal once confirmed. Then propose and apply eligibility for account 1. Wait for confirmation between each state change. Return to **Offerings**, fund escrow and activate, then switch to account 1 in Eternl and reconnect. Load the public terms, quote a purchase within the sale window, and sign **Buy units**. A first-time buyer can enter the policy ID directly because the picker shows holdings only after purchase confirmation.
4. Switch back to the issuer in Eternl and reconnect. Select the instrument under **Instrument servicing**. Attach checkpoint authority and apply any pending Settings update. After the purchase has confirmed, open **Publish checkpoint**, use **Fill test values** to load the latest indexed block, and enter account 1's actual confirmed units and the other holders you intend to include in the distribution. Sign and wait for confirmation.
5. Open **Distributions → Fund distribution**. Pre-filled test values use a gross 10 test ADA payment and a 30-minute claim deadline. Check the checkpoint and reclaim address, then sign. Keep the servicing page open while switching accounts so it retains the distribution terms and seed. Once funding confirms, switch back to account 1 in Eternl, reconnect, and sign **Claim share** before the deadline.

A non-accredited buyer is a holder absent from the offering's accreditation list. Once approved under instrument eligibility, that buyer can purchase up to the offering's cumulative non-accredited limit. For the demo, choose a minimum and limit that allow account 1's intended purchase without accreditation.

Select the instrument in **Offerings** to see its **Available offerings**. The workspace records public terms when an offering is submitted and reads its live status from Preprod. Select a listing to load and lock its exact terms. Use **Refresh offerings** after a confirmation. For offerings created before the catalog was added, load the original public terms from the same browser or import the issuer's saved description. **Start a new offering** opens a separate editable form for fresh test values.

The Preprod browser pins the official USDCx policy ID and asset name. Cardano native assets can be minted under a custom policy, and the SDK's local Yaci test uses a mock asset. A custom Preprod payment asset requires an explicit offering configuration change.

### Workspace tabs vs. SDK builders

| UI tab | What it exposes in `/preprod` UI | Verified SDK / Yaci counterpart |
|---|---|---|
| **Create instrument** (`#create`) | 3-step (or 4-step with UTxO split) setup for `0.1.0` standard, `0.2.0` issuance-fee, and `0.3.0` redemption profiles, plus optional `Fill test values` helper. | `prepareIssuerInstrument`, `registerIssuerParts`, `launchParts` in [`issuer.ts`](../off-chain/src/issuer.ts) |
| **Find instrument** (`#find`) | Queries Preprod registry + Settings UTxO for instruments recorded in `off-chain/.issuer-preprod/`, shows modules, eligible holders, and pending proposals. | `readIssuerRegistryNode`, `verifyIssuerRegistration`, `describeIssuerInstrument` |
| **Mint initial supply** (`#issue`) | One-shot minting of exact `initialSupply` across up to 64 approved recipients (checks funded redemption state first for `0.3.0`). | `issueInitialParts`, `issuerIssueAction` |
| **Holder eligibility** (`#holders`) | Two-step `propose` and delayed `apply` updates to the active Settings allowlist (up to 64 credentials). | IOG Settings `proposeParts` / `applyParts` + `instrumentConfigData` |
| **Transfer assets** (`#transfers`) | Single-party **Holder transfer** and buyer-first **Settle a sale** (ADA DvP draft). Both wallets sign through the same server before the draft expires. | `issuerTransferParts`, `issuerSettlementParts` |
| **Offerings** (`#offerings`) | USD-tiered `USDCx` offering (`Create offering`, `Fund escrow`, `Activate`, `Buy units`, `Pause`, `Resume`, `Update accreditation`, `Finalize`, plus JSON terms export/import). The quote reads live offering state. | [`usdcx-sto.ts`](../off-chain/src/usdcx-sto.ts) (`prepareUsdcxOffering`, `attachUsdcxOfferingParts`, `buyUsdcxOfferingParts`, `manageUsdcxOfferingParts`, `finalizeUsdcxOfferingParts`) |
| **Instrument servicing** (`#servicing`) | Checkpoints (`attach`, `publish` with explicit block-attested balances), Distributions (`fund`, `claim`, `reclaim`), Voting (`open`, `cast`, `commit`, `reveal`, `close`), Vesting (`attach`, `settings_apply`, `fund`, `release`, `revoke`), Redemption (`fund`, `publish_ref`, `redeem`, `cancel`). | [`servicing.ts`](../off-chain/src/servicing.ts), [`checkpoint-modules.ts`](../off-chain/src/checkpoint-modules.ts), [`instrument-custody.ts`](../off-chain/src/instrument-custody.ts) |

New instrument forms default to factory `0.3.0` and prefill three approved demo holders. Fee-enabled profiles in the workspace fix the issuance fee at 2 test ADA paid to the displayed treasury during the initial mint. A resumed registration keeps its original terms.
| **Help** (`#help`) | Lifecycle and wallet guidance, GitBook architecture, and roadmap. | [SDK integration guide](../off-chain/ISSUER-SDK.md) |

## How the pieces fit

```mermaid
flowchart TD
    Person["Issuer or investor"]
    Workspace["Browser workspace (off-chain/web/)"]
    Server["Reference server (web.ts)"]
    Indexer["Blockfrost/Demeter (Preprod) or Yaci Store"]
    App["Independent SDK integration"]
    SDK["MeshJS transaction builders (off-chain/src/)"]
    Blueprint["Generated CIP-57 blueprint (blueprint/plutus.json)"]
    Aiken["Aiken validator source (on-chain/)"]
    Ledger["Cardano ledger"]

    Person -->|"CIP-30 Eternl (Preprod unverified)"| Workspace
    Workspace -->|"Build unsigned tx & return wallet witnesses"| Server
    Server -->|"Submit signed tx"| Ledger
    Server -->|"Chain state & tx confirmation"| Indexer
    Person -->|"Programmatic or custom wallet client"| App
    App -->|"Supply UTxOs, deployment & terms"| SDK
    Aiken -->|"Compile scripts & schemas"| Blueprint
    Blueprint -->|"Load script bytes & parameters"| SDK
    SDK -->|"Return MeshJS PartEntry[] builders"| App
    App -->|"Submit assembled, signed tx"| Ledger
    Ledger -->|"Run CIP-113 core, Settings & instrument scripts"| Result["Accept or reject transaction"]
```

On Cardano, **instrument holdings live in spendable UTxOs** locked at the CIP-113 core's `programmable_logic_base` script address, with each UTxO's inline stake credential identifying its holder. An **instrument** is uniquely identified by its network, policy ID, and asset name (tickers such as `HEN` are display metadata). A transfer or **atomic DvP settlement** consumes the seller's holding UTxO and, in the same transaction, creates new outputs delivering units to the buyer's programmable address, ADA payment to the seller, and any remaining token change back to the seller.

The **Settings UTxO** holds the instrument's current typed `InstrumentConfig` (up to 64 approved stake credentials, the disclosure terms Blake2b-256 hash, and an optional transfer start timestamp) under a one-shot Settings NFT with `Close` and `Burn` disabled. Transactions read active Settings as a reference input, so a pending eligibility proposal cannot unlock a trade until the configured delay elapses and the applier executes `apply`:

```mermaid
sequenceDiagram
    participant I as Issuer (Proposer / Applier)
    participant M as Trading client / SDK
    participant C as Cardano ledger
    participant S as Settings validator

    I->>C: Submit authorized Settings proposal
    C->>S: Record pending config + nextApply timestamp
    Note over C: Active eligible_holders list remains unchanged
    M->>C: Attempt transfer/settlement for newly proposed buyer
    C-->>M: Rejected (buyer not in active Settings)
    I->>C: Submit apply transaction after applyDelay
    C->>S: Promote pending config to active Settings UTxO
    M->>C: Rebuild trade with new Settings ref + buyer/seller witnesses
    C-->>M: Accepted: token delivery and payment settle atomically
```

For primary offerings, **USDCx** uses Circle's official `USDCx` policy on Preprod (`asset1ejelsh8crza8dyghxzsjhkjqutzr7q3dnregng`) and Mainnet (`asset1e7eewpjw8ua3f2gpfx7y34ww9vjl63hayn80kl`), while Yaci integration tests mint a local native asset with the same asset name (`5553444378`, 6 decimals). See [the USDCx offering spec](../spec/usdcx-sto.md) for tier and accreditation rules.

## Concrete scenarios (reproducible on Yaci DevKit)

### Scenario 1: Two-issuer isolation, delayed allowlist change, and atomic ADA settlement

Run `just build && just -f devnet/Justfile test-issuer`. In [`issuer.integration.test.ts`](../off-chain/src/issuer.integration.test.ts):

1. Two independent issuers (**Issuer A** using `0.1.0` fee-free, **Issuer B** using `0.2.0` with a 5 ADA issuance fee and inline receipt) deploy separate Settings, rules, and CIP-113 policies on the same core. Issuer A approves only the seller; Issuer B approves both seller and buyer.
2. Transferring Issuer B's asset to the buyer succeeds; transferring Issuer A's asset to the same buyer fails on-chain (`EVALUATION_FAILED`).
3. Issuer A proposes adding the buyer with a 2-second `applyDelay`. Transfers attempted while the proposal is pending still fail until the delay passes and Issuer A applies the new Settings.
4. The buyer builds and funds an atomic settlement (`issuerSettlementParts`) for 40 of the seller's 100 units against 5 ADA; both buyer and seller sign the exact same transaction body, delivering 40 units to the buyer's programmable address, 5 ADA to the seller, and 60 units of change back to the seller.

### Scenario 2: USD-tiered `USDCx` primary offering

Included in `just -f devnet/Justfile test-issuer` (`off-chain/src/issuer.integration.test.ts`):

1. An issuer prepares a `20`-unit instrument and a two-tier offering (`10` units at `1 USDCx`, `10` units at `2 USDCx`; minimum `3 USDCx`; non-accredited cumulative cap `13 USDCx`), attaches the offering state NFT alongside Settings, mints all `20` units directly into the offering's `sale.escrow` address, and activates the sale.
2. The test verifies pause/resume enforcement, cumulative limit rejection before accreditation, rejection when the treasury output is omitted, and two consecutive purchases (`12` units for `14 USDCx`, then `1` unit for `2 USDCx`) before finalizing after `endsAt` to return the `7` unsold units to the issuer's reserve.

### Scenario 3: Post-issuance asset servicing and maturity repayment

Run `just build && just -f devnet/Justfile test-servicing`. In [`servicing.integration.test.ts`](../off-chain/src/servicing.integration.test.ts):

1. An issuer launches a `24`-unit `0.3.0` redeemable bond (`dueAt`, `2` mock `USDCx` principal per unit), funds the `48 USDCx` redemption reserve and publishes its reference script before minting, attaches a `6`-unit revocable vesting grant and checkpoint authority, and mints `12` units to a holder, `6` to the issuer, and `6` to the vesting escrow.
2. The issuer publishes a block-anchored checkpoint from `checkpointHoldings`, the holder releases `1` vested unit and the issuer revokes the remaining unvested grant back to reserve.
3. Using the checkpoint weights (`12` of `24` units), the issuer funds an `18 USDCx` dividend with `10%` withholding on the holder (paying `10.8 USDCx` net and `1.2 USDCx` withheld, then reclaiming the unclaimed `6 USDCx` after deadline), plus an `18 ADA` distribution preserving the `4 ADA` state deposit.
4. Both a transparent poll and a salted commit–reveal poll execute against the same checkpoint weights.
5. After maturity, the holder burns `5` bond units and atomically receives `10 USDCx` from the reserve; a separate unissued `0.3.0` bond demonstrates pre-issuance cancellation by consuming its unused issuance seed and recovering its funded reserve.

## Read the code and architecture docs

### Architecture & specification docs

- [Repository overview and commands](../README.md)
- [Project roadmap](roadmap.md)
- [Protocol architecture and transaction lifecycle](../spec/issuer-toolkit.md)
- [Architecture decisions and verification boundaries](../spec/architecture-decisions.md)
- [Full Polymath parity inventory and revenue foundation](../spec/parity-roadmap.md)
- [USD-tiered USDCx offering spec](../spec/usdcx-sto.md)
- [Instrument servicing spec](../spec/instrument-servicing.md)
- [MeshJS SDK integration guide](../off-chain/ISSUER-SDK.md)
- [Devnet & CIP-113 core harness guide](../devnet/README.md)

### Implementation by task

| Question | Start here |
|---|---|
| Where does the browser workspace route views and handle Eternl? | [`Issuer.tsx`](../off-chain/web/src/Issuer.tsx), [`OfferingPanel.tsx`](../off-chain/web/src/OfferingPanel.tsx), [`ServicingPanel.tsx`](../off-chain/web/src/ServicingPanel.tsx), [`issuerClient.ts`](../off-chain/web/src/issuerClient.ts) |
| Where does the local server enable `/preprod` vs disable `/local`? | [`web.ts`](../off-chain/src/web.ts), [`preprod-core.ts`](../off-chain/src/preprod-core.ts), [`preprod-issuer.ts`](../off-chain/src/preprod-issuer.ts), [`preprod-servicing.ts`](../off-chain/src/preprod-servicing.ts) |
| Where does the public SDK build issuance, transfer, offering, and servicing transactions? | [`index.ts`](../off-chain/src/index.ts), [`issuer.ts`](../off-chain/src/issuer.ts), [`usdcx-sto.ts`](../off-chain/src/usdcx-sto.ts), [`servicing.ts`](../off-chain/src/servicing.ts), [`checkpoint-modules.ts`](../off-chain/src/checkpoint-modules.ts), [`instrument-custody.ts`](../off-chain/src/instrument-custody.ts) |
| Where do Aiken validators enforce eligibility, offering tiers, and redemption? | [`rules.ak`](../on-chain/lib/toolkit/rules.ak), [`issuance_rule.ak`](../on-chain/validators/issuance_rule.ak), [`issuance_fee_rule.ak`](../on-chain/validators/issuance_fee_rule.ak), [`usdcx_sto.ak`](../on-chain/validators/usdcx_sto.ak), [`redeemable_issuance.ak`](../on-chain/validators/redeemable_issuance.ak) |
