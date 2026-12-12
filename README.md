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

Run the issuer lifecycle on a throwaway Yaci chain. The suite deploys the pinned CIP-113 core, tests issuer-specific eligibility and atomic settlement, then attaches and closes a USD-tiered offering using a local mock USDCx policy.

```bash
just build
just -f devnet/Justfile test-issuer
```

## Architecture

```
cardano-hackathon/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (TypeScript)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

### React Gift Card Playground

Run `just build` from the repo root. React handles the forms and transaction
status in `off-chain/web/src/App.tsx`, and Vite compiles the browser bundle.
The loopback-only Node server in `off-chain/src/web.ts` reads the network config
and calls MeshJS. MeshJS builds, signs, and submits transactions using the Aiken
blueprint and a server-side test wallet. The browser receives transaction hashes
and confirmation status.

Open **Learn** in either playground. Start with the practice network and wallets,
then click through funding, building, signing, submission, and confirmation.
The transaction log explains each action. Click a term to see its definition
and the closest EVM concept. The five browser simulations cover an ADA payment,
a native token’s lifecycle, an ADA-only script lock, a counter update, and gift
card creation and redemption. Use the gift-card playground for the live
transaction exercise.

#### Local Yaci

Start the chain with `just -f devnet/Justfile dev` in a separate terminal (use
WSL for Yaci on Windows). Configure a throwaway wallet in `off-chain/.env.local`
using `off-chain/.env.example` as a guide. Then run:

```bash
cd off-chain
npm run ui
```

Open [the playground](http://localhost:4173) to create a gift, wait for it to
confirm, and redeem it. Creation funds the local wallet from the Yaci faucet
and fills in the transaction hash for redemption.

#### Cardano Preprod

Preprod reads its provider key from `off-chain/.env.preprod.local`, which Git
ignores. It can sign with Eternl in your browser or with the server test
wallet. Local Yaci can keep running alongside it.

1. In Eternl, select **Cardano Preprod** and copy your **Receive** address.
   For the optional server wallet, run `npm run wallet:preprod` from
   `off-chain/` to create one and print its public payment address.
2. Open the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet),
   choose **Preprod Testnet**, choose **Receive test ADA**, and paste that
   `addr_test1...` address. Wait for the funds to arrive before creating a gift.
3. In the [Demeter Console](https://console.demeter.run), create a **Blockfrost**
   port for **Cardano Preprod**. Copy its API key to `DEMETER_API_KEY` in
   `off-chain/.env.preprod.local` (copy `.env.preprod.example` if needed).
   The server constructs the
   [Blockfrost-compatible provider URL](https://demeter.run/docs/blockfrost)
   from that key. The CLI and React server both use MeshJS, and in this mode
   the React server uses Demeter for chain reads and submission.
4. From `off-chain/`, run `npm run ui -- --network preprod` and open
   [the Preprod playground](http://localhost:4174). Verify the header says
   **Cardano Preprod**. Click **Connect Eternl** and approve access. Create a
   gift with 5 test ADA, review and approve the transaction in Eternl, wait for
   confirmation, then redeem it. Use the creation hash from this network.

The UI reads the selected mode on server startup. Preprod uses the hosted
provider and a funded wallet. The local mode uses the Yaci endpoints published
in the root `.env`. The server builds the unsigned transaction and Eternl
returns the signature through [CIP-30](https://cips.cardano.org/cip/CIP-0030).
The server verifies it and submits through Demeter. Eternl keeps its own
recovery phrase. Keep the provider key and any server-wallet recovery phrase
in the ignored config file.

### Component commands

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

## CLI network configuration

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for **preview**:

```bash
CARDANO_NETWORK=preview
```
For the CLI, `CARDANO_NETWORK` can be `preview`, `preprod`, or `mainnet`. An
active `INDEXER_URL` points the CLI to local Yaci. For a public network, leave
`INDEXER_URL` blank and set a matching [Demeter](https://demeter.run) API key
(`DEMETER_API_KEY`) in the gitignored `off-chain/.env.local`.
