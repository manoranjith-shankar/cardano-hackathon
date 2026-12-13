# Devnet — Yaci DevKit & CIP-113 Core Harness

[Yaci DevKit](https://devkit.yaci.xyz) runs a private Cardano **devnet** on your
machine: a local node plus the **Yaci Store** indexer (`http://localhost:8080/api/v1/`)
and the admin/faucet API (`http://localhost:10000`).

## Windows + Ubuntu WSL Execution Route

`@bloxbean/yaci-devkit` (`0.12.0`) runs on Linux x64 and macOS arm64, not natively
on Windows. On Windows hosts with Ubuntu WSL (`wsl -d Ubuntu`):

1. **Yaci DevKit runs inside Ubuntu WSL** (user-space binary at
   `~/.local/bin/yaci-devkit` / `~/.local/share/yaci-devkit`, using cached node and
   indexer components under `~/.yaci-cli`).
2. **Off-chain Node/Vitest suites run on the Windows host** (matching Windows
   `off-chain/node_modules`), connecting to `http://localhost:8080/api/v1/` and
   `http://localhost:10000` over WSL2 localhost port forwarding.
3. `devnet/Justfile` sets `windows-shell := ["powershell.exe", ...]` and delegates
   Windows runs to [`scripts/devnet-runner.mjs`](scripts/devnet-runner.mjs),
   while Unix/WSL runs preserve [`scripts/devnet-test.sh`](scripts/devnet-test.sh).

## Tasks

| Command | What it does |
|---|---|
| `just -f devnet/Justfile test` | Ephemeral devnet, [chain smoke test](integration.test.mjs), CIP-113 deployment, and both lifecycle suites. |
| `just -f devnet/Justfile test-cip113` | Ephemeral devnet verification of the real IOG ContractsLibrary v0.2.0 CIP-113 core deployment. |
| `just -f devnet/Justfile test-issuer` | Ephemeral devnet, CIP-113 core deployment and the issuer SDK lifecycle suite, including the USDCx offering. |
| `just -f devnet/Justfile test-servicing` | Ephemeral devnet, CIP-113 core deployment, and the instrument servicing lifecycle suite. |
| `just -f devnet/Justfile deploy-cip113` | Deploy the CIP-113 core onto an already-running devnet and write `.cip113-deployment.json`. |
| `just -f devnet/Justfile dev` | Start a persistent devnet and publish `INDEXER_URL`, `INDEXER_PORT`, `YACI_ADMIN_URL` to `../.env`. |
| `just -f devnet/Justfile clean` | Stop Yaci processes, clear connection details from `../.env`, and remove transient artifacts. |
| `just -f devnet/Justfile status` | Check Ubuntu WSL availability, user-space `yaci-devkit`, and issuer E2E entry presence. |

## IOG ContractsLibrary v0.2.0 CIP-113 Harness (`cip113/`)

[`cip113/`](cip113/) traces `input-output-hk/contracts-library` (`v0.2.0`)
directly for compatible on-chain CIP-113 core deployment on Yaci DevKit 0.12:

- [`cip113/blueprint.ts`](cip113/blueprint.ts) — vendored unparameterized Plutus V3 core scripts (`always_fail`, `protocol_params`, `issuance_cbor_hex_mint`, `registry`, `programmable_logic_base`, `transfer`, `third_party`, `unfracking`, `issuance_logic`, `programmable_logic_global`, `upgrade_multisig`).
- [`cip113/scripts.ts`](cip113/scripts.ts) & [`cip113/deploy.ts`](cip113/deploy.ts) — dependency-ordered parameter application and 5-step genesis deployment (`deployCore`).
- [`cip113/devnet.ts`](cip113/devnet.ts) — `makeProvider` (with live `epochs/latest/parameters` cost model loading for PV11/Yaci 0.12 and HTTP 200/202 `submitTx` handling), `OfflineEvaluatorScalus` evaluator, slot-config derivation, and `fundedAccount` helpers.
- [`cip113/bootstrap.ts`](cip113/bootstrap.ts) — standalone deployer writing `CIP113_DEPLOYMENT_PATH` (default `.cip113-deployment.json`).

## Test the Cardano RWA builders toolkit MVP v0.01

The devnet harness targets `../off-chain/src/issuer.integration.test.ts` for
end-to-end verification against live Yaci + CIP-113 core:

1. **Two issuer configurations** — independent `instrument_settings`, `issuance_rule`, `transfer_rule`, and `disabled_rule` deployments on the shared CIP-113 core.
2. **Initial issuance** — one-shot `issuance_rule` + `issuance_logic` minting into `programmable_logic_base` custody for approved holders.
3. **Issuer-specific eligibility** — the same buyer can receive Issuer B’s asset while Issuer A’s policy rejects the transfer.
4. **Permitted transfer** — eligible holder-authorized transfer satisfying `transfer_rule` and `programmable_logic_global`.
5. **Atomic settlement** — single transaction swapping programmable asset to an eligible buyer against ADA payment to the seller with both parties' signatures.

Run `just build-on-chain` before invoking a devnet lifecycle test directly, or use `just test` from the repository root. The runner starts the chain,
deploys the core and passes its public manifest to the test through
`CIP113_DEPLOYMENT_PATH`. Set `CARDANO_INIT_REQUIRE_DEVNET=1` to make missing
Yaci tooling or the issuer blueprint fail a test run.
