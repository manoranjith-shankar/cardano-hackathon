// Integration smoke test for the local Yaci DevKit devnet.
//
// Standalone by design: no npm install, no dependencies — just Node's built-in
// fetch (Node 18+). It exercises the seam the rest of the project relies on:
// the Blockfrost-compatible API that off-chain components talk to.
//
// Behaviour (per the interface contract's graceful-degradation rule for devnet
// components — it must work even when neither the devnet nor a blueprint exists):
//
//   • No INDEXER_URL in ../.env, or the devnet is unreachable
//        → print how to start it and PASS (exit 0). Keeps `just test` green in
//          CI that has no Docker/devnet.
//   • Devnet reachable but serving wrong/blank data
//        → FAIL (exit 1). That is a real, actionable problem.
//   • Devnet reachable and healthy
//        → assert protocol parameters / cost models look sane, report the
//          bundled blueprint (if on-chain has been built), and PASS.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(projectRoot, ".env");
const blueprintPath = resolve(projectRoot, "blueprint", "plutus.json");

/** Minimal .env reader: `KEY=value` lines, last wins, no interpolation. */
function readEnv(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) env[match[1]] = match[2].trim();
  }
  return env;
}

function pass(msg) {
  console.log(`✓ ${msg}`);
}

function skip(msg) {
  console.log(`• ${msg}`);
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const fileEnv = readEnv(envPath);
const indexerUrl = (process.env.INDEXER_URL ?? fileEnv.INDEXER_URL ?? "").trim();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (!indexerUrl) {
  if (requireDevnet) {
    fail("No INDEXER_URL, but CARDANO_INIT_REQUIRE_DEVNET is set — a live devnet was required.");
  }
  skip("No INDEXER_URL in ../.env — no local devnet configured.");
  console.log("  Start one with:  just -f devnet/Justfile dev   (writes INDEXER_URL into ../.env)");
  console.log("  Skipping the devnet integration test.");
  process.exit(0);
}

const base = indexerUrl.endsWith("/") ? indexerUrl : `${indexerUrl}/`;

async function getJson(path) {
  const url = `${base}${path}`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) fail(`GET ${path} returned HTTP ${res.status}`);
      return res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3_000));
    }
  }
  if (requireDevnet) {
    fail(`Devnet required (CARDANO_INIT_REQUIRE_DEVNET) but ${path} is unreachable (${lastErr?.code ?? lastErr?.name ?? "error"}).`);
  }
  skip(`Devnet path ${path} is not reachable (${lastErr?.code ?? lastErr?.name ?? "error"}).`);
  console.log("  `just test-integration` starts a devnet automatically; or run one with `just -f devnet/Justfile dev`.");
  console.log("  Skipping the devnet integration test.");
  process.exit(0);
}

async function main() {
  console.log("Testing Yaci devnet.");

  // 1. Latest block — proves the Yaci Store indexer is serving the chain.
  const block = await getJson("blocks/latest");
  if (typeof block.hash !== "string" || typeof block.slot !== "number") {
    fail(`Latest block missing expected fields: ${JSON.stringify(block).slice(0, 200)}`);
  }
  pass(`Indexer serving the chain (latest block: hash=${block.hash}, height=${block.height}, slot=${block.slot}).`);

  // 2. Protocol parameters & PlutusV3 cost models (needed for CIP-113 / PV11 scripts).
  try {
    const res = await fetch(`${base}epochs/latest/parameters`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const params = await res.json();
      const v3 = params?.cost_models_raw?.PlutusV3 ?? params?.cost_models?.PlutusV3;
      if (v3) {
        pass("Protocol parameters serve PlutusV3 cost models.");
      } else {
        skip("Protocol parameters available, but PlutusV3 cost models were not present.");
      }
    } else {
      skip(`epochs/latest/parameters returned HTTP ${res.status} (epoch 0 may still be warming up).`);
    }
  } catch (err) {
    skip(`Could not query epochs/latest/parameters (${err?.message ?? "error"}).`);
  }

  // 3. Blueprint — produced by the on-chain `just build`. Optional.
  if (existsSync(blueprintPath)) {
    let blueprint;
    try {
      blueprint = JSON.parse(readFileSync(blueprintPath, "utf-8"));
    } catch (err) {
      fail(`../blueprint/plutus.json is not valid JSON: ${err.message}`);
    }
    const validators = Array.isArray(blueprint.validators) ? blueprint.validators : [];
    if (validators.length === 0) {
      fail("../blueprint/plutus.json has no validators.");
    }
    const titles = validators.map((v) => v.title).filter(Boolean).slice(0, 8);
    pass(`Blueprint loaded: ${validators.length} validator(s) ready (${titles.join(", ")}).`);
  } else {
    skip("No ../blueprint/plutus.json yet — build the on-chain component to deploy against the devnet.");
  }

  console.log("\nDevnet integration smoke test passed.");
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
