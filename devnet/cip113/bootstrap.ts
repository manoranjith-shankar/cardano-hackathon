/**
 * Bootstrap and verify a live CIP-113 core deployment on the running Yaci
 * devnet, writing the public deployment manifest for off-chain e2e suites.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { deployCore, writeDeploymentManifest } from "./deploy.js";
import {
  devnetReachable,
  fundedAccount,
  getStoreUrl,
  makeProvider,
} from "./devnet.js";

const here = dirname(fileURLToPath(import.meta.url));
const defaultManifestPath = resolve(here, "..", ".cip113-deployment.json");
const manifestPath = (
  process.env.CIP113_DEPLOYMENT_PATH ?? defaultManifestPath
).trim();

async function main() {
  const storeUrl = getStoreUrl();
  if (!(await devnetReachable(storeUrl))) {
    throw new Error(
      `Yaci devnet is not reachable at ${storeUrl}. Start it with \`just -f devnet/Justfile dev\` or \`just -f devnet/Justfile test-cip113\`.`,
    );
  }

  const provider = makeProvider();
  console.log(`Bootstrapping IOG ContractsLibrary v0.2.0 CIP-113 core on ${storeUrl} ...`);
  const payer = await fundedAccount(
    provider,
    [20_000, 20_000, 20_000, 20_000, 20_000, 20_000, 20_000, 20_000],
  );
  const deployment = await deployCore(provider, payer);
  writeDeploymentManifest(manifestPath, deployment);

  console.log(`✓ CIP-113 core deployed cleanly:`);
  console.log(`  paramsPolicy:              ${deployment.core.paramsPolicy}`);
  console.log(`  registryNodeCs:            ${deployment.core.registryNodeCs}`);
  console.log(`  programmableLogicBaseHash: ${deployment.core.programmableLogicBaseCred.hash}`);
  console.log(`  programmableLogicGlobal:   ${deployment.core.programmableLogicGlobalHash}`);
  console.log(`  issuanceLogicHash:         ${deployment.core.issuanceLogicHash}`);
  console.log(`  manifest:                  ${manifestPath}`);
}

main().catch((err) => {
  console.error("✗ CIP-113 core bootstrap failed:", err);
  process.exit(1);
});
