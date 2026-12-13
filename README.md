# Cardano Issuer Toolkit

An open-source toolkit for issuing programmable assets on Cardano. Issuers deploy their own instrument and select its rules. Independent applications can build transfers and delivery-versus-payment transactions using the same MeshJS SDK.

## Issuer toolkit

- [Protocol architecture and lifecycle](spec/issuer-toolkit.md)
- [Architecture decisions and implementation status](spec/architecture-decisions.md)
- [Full parity inventory and revenue foundation](spec/parity-roadmap.md)
- [Create a USD-tiered USDCx offering](spec/usdcx-sto.md)
- [Service an issued instrument](spec/instrument-servicing.md)
- [Developer integration](off-chain/ISSUER-SDK.md)
- [Apache-2.0 license](LICENSE)

The project uses cardano-init, CIP-113 and IOG ContractsLibrary. The importable SDK is the transaction entry point. The browser reference screen displays the supported rule catalogue and wallet forms. Its transaction adapter and preprod deployment are pending. [cardano-init](https://github.com/input-output-hk/cardano-init) · [CIP-113](https://cips.cardano.org/cip/CIP-0113) · [IOG ContractsLibrary](https://github.com/input-output-hk/contracts-library)

## Build and test

```sh
just build
just test
```

`just build` builds the Aiken validators, the MeshJS SDK, and the reference interface. The SDK consumes the generated CIP-57 blueprint at `blueprint/plutus.json`.

With Yaci DevKit installed, `just test` also deploys the pinned CIP-113 core on a throwaway chain and exercises issuance, eligibility, secondary settlement, a USD-tiered offering with mock USDCx, and instrument servicing. Set `CARDANO_INIT_REQUIRE_DEVNET=1` to require the live run. See the [devnet guide](devnet/README.md) for setup and targeted commands.

## Reference interface

Run `just -f off-chain/Justfile dev` and open [localhost:4173](http://localhost:4173). The interface displays instrument forms, available rules, and the request format for a transaction adapter. Wallet operations require an adapter backed by a verified deployment.

## Repository layout

| Directory | Purpose |
|---|---|
| [on-chain/](on-chain/) | Aiken validators and unit tests |
| [off-chain/](off-chain/) | MeshJS SDK, issuer interface, and lifecycle tests |
| [devnet/](devnet/) | Yaci harness and CIP-113 core deployment |
| [blueprint/](blueprint/) | Shared generated CIP-57 blueprint |
| [spec/](spec/) | Protocol specification and architecture decisions |
