# Cardano RWA builders toolkit MVP v0.01

An open-source workspace and SDK for building real-world asset (RWA) products on Cardano. Register an instrument, decide who can hold it, sell its units, and carry out the obligations that follow a sale.

## Why this project exists

A tokenised equipment note might need approved buyers, a sale that closes on a specific date, resale against payment, and principal repayment at maturity. If every issuer builds those workflows from scratch, every marketplace has to learn a different way to integrate the same kind of asset.

CIP-113 gives Cardano native assets a shared framework for running ledger-enforced rules. The Cardano Foundation also documents its reference platform for registering, minting, and transferring programmable tokens. Our contribution is a single issuer workspace and reusable SDK covering the next steps too. A builder can configure a tiered USDCx offering, settle a resale for ADA in one transaction, and use checkpoints for distributions and votes. Vesting and funded redemption cover obligations that continue beyond the first sale. [CIP-113](https://cips.cardano.org/cip/CIP-0113) · [Cardano programmable tokens](https://developers.cardano.org/programmable-tokens/)

The product began with Polymath Core on the Ethereum Virtual Machine (EVM). Its registry, factory, and purpose-built modules showed how issuers could compose a product around an asset. Here, Cardano’s ledger validates each operation against the instrument’s registered rules. An independent app can assemble the transaction through the same SDK. [Polymath Core](https://developers.polymath.network/polymath)

# Links
Deployed FE: https://cardano-hackathon-theta.vercel.app/preprod <br />
Demonstration: https://drive.google.com/drive/folders/1jyDPkdvFhzyfXbjdmzgXjyna8f9_0L4N?usp=sharing

[Cardano RWA Builders Toolkit pitch deck (PDF)](Pitch/Cardano-RWA-Pitch.pdf)

### Token Offering Lifecycle

Follow every step of the demo to understand how the product works end to end, from registering and issuing an instrument through opening an offering, buying units, publishing a checkpoint, claiming a distribution, and recovering unsold units. [Token Offering Lifecycle demo on GitBook](https://cardano-toolkit.gitbook.io/cardano-hackathon/demo)

## Documentation

Read the [Cardano RWA Builders Toolkit on GitBook](https://cardano-toolkit.gitbook.io/cardano-hackathon/) for the project guide and [detailed architecture](https://cardano-toolkit.gitbook.io/cardano-hackathon/architecture).

- [Use the workspace](docs/issuer-workspace.md) and [explore seven prospective customer pilots](docs/customer-use-cases.md)
- [Roadmap after a hackathon win or approved funding](docs/roadmap.md)

- [Protocol architecture and lifecycle](spec/issuer-toolkit.md)
- [Architecture decisions and implementation status](spec/architecture-decisions.md)
- [Full parity inventory and revenue foundation](spec/parity-roadmap.md)
- [Create a USD-tiered USDCx offering](spec/usdcx-sto.md)
- [Service an issued instrument](spec/instrument-servicing.md)
- [Developer integration](off-chain/ISSUER-SDK.md)
- [Apache-2.0 license](LICENSE)

The project uses cardano-init, CIP-113 and IOG ContractsLibrary. The browser uses the MeshJS SDK and Eternl for supported Preprod transactions. Independent apps can use the same SDK builders. [cardano-init](https://github.com/input-output-hk/cardano-init) · [CIP-113](https://cips.cardano.org/cip/CIP-0113) · [IOG ContractsLibrary](https://github.com/input-output-hk/contracts-library)

## Build and test

```sh
just build
just test
```

`just build` builds the Aiken validators, the MeshJS SDK, and the reference interface. The SDK consumes the generated CIP-57 blueprint at `blueprint/plutus.json`.

With Yaci DevKit installed, `just test` also deploys the pinned CIP-113 core on a throwaway chain and exercises issuance, eligibility, secondary settlement, a USD-tiered offering with mock USDCx, and instrument servicing. Set `CARDANO_INIT_REQUIRE_DEVNET=1` to require the live run. See the [devnet guide](devnet/README.md) for setup and targeted commands.

## Reference interface

[Open the workspace guide](docs/issuer-workspace.md) for detailed demo and local devnet steps.

### Run against Cardano Preprod

1. In the [Demeter console](https://console.demeter.run), create a **Blockfrost port for Cardano Preprod**. Copy its API key. The workspace uses that key to construct the Demeter provider URL, so paste the key itself.
2. From the repository root, copy the [Preprod environment example](off-chain/.env.preprod.example).

   ```sh
   cp off-chain/.env.preprod.example off-chain/.env.preprod.local
   ```

   Open `off-chain/.env.preprod.local` and enter the key after `DEMETER_API_KEY=`. Git ignores this file. A `DEMETER_API_KEY` set in the server process environment takes precedence.
3. Build the validator blueprint and start the workspace from the repository root.

   ```sh
   just -f on-chain/Justfile build
   just -f off-chain/Justfile dev
   ```

4. Open [localhost:4173/preprod](http://localhost:4173/preprod). Connect an Eternl browser wallet on **Cardano Preprod** with spendable test ADA. Use **Create instrument** and approve each step in Eternl. After registration confirms, use **Find instrument** and **Mint initial supply**. Signing keys stay in Eternl.

For a hosted Preprod deployment, set the same `DEMETER_API_KEY` in the transaction server's environment. On Vercel, connect a private Blob store for issuer records and settlement drafts. Include the generated blueprint when building the backend.

### Run against the local devnet

Start Yaci with `just -f devnet/Justfile dev` and start the workspace with `just -f off-chain/Justfile dev` in a second terminal. Open [localhost:4173](http://localhost:4173) and select **Local**.

### Use the workspace

**Offerings** configures the sale window and USDCx price tiers. Apply the escrow eligibility proposal, fund and activate the offering, then share the public offering terms with a buyer. **Transfer assets → Settle a sale** starts from the buyer wallet. The seller signs the same draft ID on the same workspace server before it expires. **Instrument servicing** exposes the module actions. Checkpoint publication requires an issuer-attested snapshot. For the redemption profile, fund its state before minting and publish its reference script before redemption.

**Help** explains the issuer workflow and links to the SDK for additional operations.

## Repository layout

| Directory | Purpose |
|---|---|
| [on-chain/](on-chain/) | Aiken validators and unit tests |
| [off-chain/](off-chain/) | MeshJS SDK, issuer interface, and lifecycle tests |
| [devnet/](devnet/) | Yaci harness and CIP-113 core deployment |
| [blueprint/](blueprint/) | Shared generated CIP-57 blueprint |
| [spec/](spec/) | Protocol specification and architecture decisions |
