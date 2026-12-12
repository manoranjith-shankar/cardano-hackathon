// Windows + Ubuntu WSL devnet runner for Yaci DevKit.
//
// Preserves the cardano-init interface contract:
//   - Ephemeral `test` / `test-issuer` / `test-cip113` runs never modify ../.env
//     and pass INDEXER_URL + YACI_ADMIN_URL via process environment.
//   - Persistent `dev` writes ../.env via scripts/set-env.mjs; `clean` clears it.
//   - Never reads or prints ../.env.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const devnetDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = resolve(devnetDir, "..");
const offChainDir = resolve(projectRoot, "off-chain");
const cip113Dir = resolve(devnetDir, "cip113");
const issuerTestRel = "src/issuer.integration.test.ts";
const issuerTestAbs = resolve(offChainDir, issuerTestRel);
const logPath = resolve(devnetDir, ".yaci-devnet.log");
const defaultManifestPath = resolve(devnetDir, ".cip113-deployment.json");

const API_URL = "http://localhost:8080/api/v1/";
const ADMIN_URL = "http://localhost:10000";
const WSL_DISTRO = process.env.YACI_WSL_DISTRO?.trim() || "Ubuntu";

const requireDevnet =
  (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";
const requireIssuerE2e =
  (process.env.CARDANO_INIT_REQUIRE_ISSUER_E2E ?? "").trim() !== "";

const YACI_DISCOVERY_SNIPPET = [
  'export PATH="$HOME/.local/bin:$HOME/.local/share/yaci-devkit/node_modules/.bin:$PATH"',
  'if command -v yaci-devkit >/dev/null 2>&1; then command -v yaci-devkit; exit 0; fi',
  'for p in "$HOME/.local/bin/yaci-devkit" "$HOME/.local/share/yaci-devkit/node_modules/.bin/yaci-devkit" /var/tmp/cardano-hackathon-local.*/node_modules/.bin/yaci-devkit; do',
  '  if [ -x "$p" ]; then printf "%s\\n" "$p"; exit 0; fi',
  "done",
  "exit 1",
].join("\n");

function wslSync(script, stdio = "pipe") {
  return spawnSync("wsl.exe", ["-d", WSL_DISTRO, "-e", "bash", "-s"], {
    input: script,
    encoding: "utf8",
    stdio: ["pipe", stdio, stdio],
  });
}

function hasUbuntuWsl() {
  const res = spawnSync("wsl.exe", ["-l", "-q"], { encoding: "buffer" });
  if (res.status !== 0 || !res.stdout) return false;
  // wsl.exe -l -q emits UTF-16LE on Windows.
  const text = res.stdout.toString("utf16le").replace(/\0/g, "");
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .includes(WSL_DISTRO);
}

function discoverWslYaci() {
  if (!hasUbuntuWsl()) return null;
  const res = wslSync(`${YACI_DISCOVERY_SNIPPET}\n`);
  if (res.status !== 0) return null;
  const lines = (res.stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.at(-1) ?? null;
}

function stopWslYaci() {
  if (!hasUbuntuWsl()) return;
  wslSync(
    [
      'pid_file="$HOME/.yaci-cli/yaci-cli.pid"',
      'if [ -f "$pid_file" ]; then',
      '  pid="$(cat "$pid_file" 2>/dev/null || true)"',
      '  if [ -n "$pid" ]; then kill -TERM "$pid" 2>/dev/null || true; fi',
      '  rm -f "$pid_file"',
      "fi",
      'pkill -TERM -f "$HOME/.yaci-cli/" 2>/dev/null || true',
      "sleep 1",
      'pkill -KILL -f "$HOME/.yaci-cli/" 2>/dev/null || true',
      'rm -f "$HOME/.yaci-cli/yaci-cli.pid"',
    ].join("\n"),
    "ignore",
  );
}

function runSync(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(cmd),
    ...options,
  });
  return res.status ?? 1;
}

function npmCmd() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function npxCmd() {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

function ensureCip113Installed() {
  const meshPath = resolve(cip113Dir, "node_modules", "@meshsdk", "core");
  if (!existsSync(meshPath)) {
    console.log("Installing devnet/cip113 dependencies ...");
    const code = runSync(
      npmCmd(),
      ["install", "--no-fund", "--no-audit", "--loglevel=error"],
      { cwd: cip113Dir },
    );
    if (code !== 0) {
      throw new Error("Failed to install devnet/cip113 dependencies.");
    }
  }
}

async function waitForDevnetReady(childExitedRef) {
  const deadline = Date.now() + 180_000;
  const probeAddress =
    "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
  let firstHeight;
  let chainReady = false;
  let paramsReady = false;
  let lastStatus = "no response";

  console.log(
    `Waiting for Yaci node, indexer, cost models, and faucet (up to 180s) ...`,
  );

  while (Date.now() < deadline) {
    if (childExitedRef.exited) {
      throw new Error(
        `Yaci DevKit exited prematurely (code ${childExitedRef.code}). Check ${logPath}.`,
      );
    }
    try {
      if (!chainReady) {
        const [bRes, aRes] = await Promise.all([
          fetch(`${API_URL}blocks/latest`, {
            signal: AbortSignal.timeout(5000),
          }),
          fetch(`${ADMIN_URL}/local-cluster/api/admin/devnet/tip`, {
            signal: AbortSignal.timeout(5000),
          }),
        ]);
        if (bRes.ok && aRes.ok) {
          const block = await bRes.json();
          const { tips } = await aRes.json();
          const tip = tips?.find((v) => v.nodeName === "node-1");
          if (
            Number.isInteger(tip?.blockNumber) &&
            tip.blockNumber >= 0 &&
            Number.isInteger(block.height) &&
            block.height >= 0
          ) {
            firstHeight ??= tip.blockNumber;
            chainReady =
              tip.blockNumber > firstHeight && block.height >= firstHeight;
          }
        }
      }

      if (chainReady && !paramsReady) {
        const pRes = await fetch(`${API_URL}epochs/latest/parameters`, {
          signal: AbortSignal.timeout(5000),
        });
        if (pRes.ok) {
          const params = await pRes.json();
          const hasV3 = Boolean(
            params?.cost_models_raw?.PlutusV3 || params?.cost_models?.PlutusV3,
          );
          if (hasV3) paramsReady = true;
          else lastStatus = "epochs/latest/parameters missing PlutusV3 cost model";
        } else {
          lastStatus = `epochs/latest/parameters HTTP ${pRes.status}`;
        }
      }

      if (chainReady && paramsReady) {
        const fRes = await fetch(
          `${ADMIN_URL}/local-cluster/api/addresses/topup`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ address: probeAddress, adaAmount: 2 }),
            signal: AbortSignal.timeout(20_000),
          },
        );
        if (fRes.ok) return;
        lastStatus = `topup HTTP ${fRes.status} ${await fRes.text()}`;
      }
    } catch (err) {
      lastStatus = err instanceof Error ? err.message : String(err);
    }

    await new Promise((r) => setTimeout(r, 3000));
  }

  throw new Error(
    `Timed out waiting for Yaci devnet readiness (${lastStatus}). Check ${logPath}.`,
  );
}

async function withEphemeralWslDevnet(fn) {
  const yaciBin = discoverWslYaci();
  if (!yaciBin) {
    if (requireDevnet) {
      console.error(
        `✗ yaci-devkit not found in WSL distro '${WSL_DISTRO}', and CARDANO_INIT_REQUIRE_DEVNET is set.`,
      );
      process.exit(1);
    }
    console.log(
      `• yaci-devkit not found in WSL distro '${WSL_DISTRO}' — running integration test without a devnet (it will skip).`,
    );
    const code = runSync(process.execPath, [
      resolve(devnetDir, "integration.test.mjs"),
    ]);
    process.exit(code);
  }

  stopWslYaci();
  console.log(`Starting ephemeral Yaci devnet via WSL (${WSL_DISTRO}: ${yaciBin}) ...`);
  console.log(`Logs: ${logPath}`);

  const logStream = createWriteStream(logPath, { flags: "w" });
  const child = spawn(
    "wsl.exe",
    [
      "-d",
      WSL_DISTRO,
      "-e",
      "bash",
      "-c",
      `export PATH="$HOME/.local/bin:$PATH"; rm -f "$HOME/.yaci-cli/yaci-cli.pid"; exec "${yaciBin}" up --enable-yaci-store`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);

  const exitState = { exited: false, code: null };
  child.on("exit", (code) => {
    exitState.exited = true;
    exitState.code = code;
  });

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    console.log("Tearing down ephemeral Yaci devnet ...");
    stopWslYaci();
    try {
      child.kill();
    } catch {}
    logStream.end();
  };

  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });

  try {
    await waitForDevnetReady(exitState);
    return await fn();
  } finally {
    cleanup();
  }
}

function runOffChainCommand(args, extraEnv = {}) {
  if (!existsSync(resolve(offChainDir, "package.json"))) {
    console.log("• off-chain/package.json not present — skipping off-chain suite.");
    return 0;
  }
  const env = {
    ...process.env,
    INDEXER_URL: API_URL,
    YACI_ADMIN_URL: ADMIN_URL,
    ...extraEnv,
  };
  return runSync(args[0], args.slice(1), { cwd: offChainDir, env });
}

async function cmdTest() {
  const exitCode = await withEphemeralWslDevnet(async () => {
    const env = {
      ...process.env,
      INDEXER_URL: API_URL,
      YACI_ADMIN_URL: ADMIN_URL,
    };
    const smokeCode = runSync(
      process.execPath,
      [resolve(devnetDir, "integration.test.mjs")],
      { cwd: devnetDir, env },
    );
    if (smokeCode !== 0) return smokeCode;

    console.log("Running off-chain integration tests against the devnet ...");
    return runOffChainCommand([npmCmd(), "test"]);
  });
  process.exit(exitCode);
}

async function cmdTestIssuer(testPath = issuerTestRel) {
  const exitCode = await withEphemeralWslDevnet(async () => {
    const env = {
      ...process.env,
      INDEXER_URL: API_URL,
      YACI_ADMIN_URL: ADMIN_URL,
    };
    const smokeCode = runSync(
      process.execPath,
      [resolve(devnetDir, "integration.test.mjs")],
      { cwd: devnetDir, env },
    );
    if (smokeCode !== 0) return smokeCode;

    const extraEnv = {};
    {
      ensureCip113Installed();
      const manifestPath =
        process.env.CIP113_DEPLOYMENT_PATH?.trim() || defaultManifestPath;
      const bootCode = runSync(
        npxCmd(),
        ["tsx", "bootstrap.ts"],
        {
          cwd: cip113Dir,
          env: {
            ...env,
            CIP113_DEPLOYMENT_PATH: manifestPath,
          },
        },
      );
      if (bootCode !== 0) return bootCode;
      extraEnv.CIP113_DEPLOYMENT_PATH = manifestPath;
    }

    const testFile = resolve(offChainDir, testPath);
    if (!existsSync(testFile)) {
      if (requireIssuerE2e) {
        console.error(
          `✗ Expected issuer e2e entry missing: ${testFile} (CARDANO_INIT_REQUIRE_ISSUER_E2E=1).`,
        );
        return 1;
      }
      console.log(
        `• Expected issuer e2e entry not present yet (${testPath}) — devnet & core wiring ready.`,
      );
      return 0;
    }

    console.log(`Running ${testPath} against the live Yaci devnet ...`);
    const preTestCode = runOffChainCommand([npmCmd(), "run", "bundle-blueprint"], extraEnv);
    if (preTestCode !== 0) return preTestCode;
    return runOffChainCommand(
      [npxCmd(), "vitest", "run", testPath, "--reporter=verbose"],
      extraEnv,
    );
  });
  process.exit(exitCode);
}

async function cmdTestCip113() {
  const exitCode = await withEphemeralWslDevnet(async () => {
    const env = {
      ...process.env,
      INDEXER_URL: API_URL,
      YACI_ADMIN_URL: ADMIN_URL,
    };
    const smokeCode = runSync(
      process.execPath,
      [resolve(devnetDir, "integration.test.mjs")],
      { cwd: devnetDir, env },
    );
    if (smokeCode !== 0) return smokeCode;

    ensureCip113Installed();
    return runSync(npxCmd(), ["tsx", "bootstrap.ts"], {
      cwd: cip113Dir,
      env: {
        ...env,
        CIP113_DEPLOYMENT_PATH:
          process.env.CIP113_DEPLOYMENT_PATH?.trim() || defaultManifestPath,
      },
    });
  });
  process.exit(exitCode);
}

function cmdDev() {
  const yaciBin = discoverWslYaci();
  if (!yaciBin) {
    console.error(
      `✗ yaci-devkit not found in WSL distro '${WSL_DISTRO}'. Install user-space in WSL: npm install --prefix "$HOME/.local/share/yaci-devkit" @bloxbean/yaci-devkit@0.12.0 && ln -sf "$HOME/.local/share/yaci-devkit/node_modules/.bin/yaci-devkit" "$HOME/.local/bin/yaci-devkit"`,
    );
    process.exit(1);
  }
  const setEnvCode = runSync(process.execPath, [
    resolve(devnetDir, "scripts", "set-env.mjs"),
  ]);
  if (setEnvCode !== 0) process.exit(setEnvCode);

  stopWslYaci();
  console.log(`Starting persistent Yaci DevKit in WSL (${WSL_DISTRO}) — Ctrl-C to stop ...`);
  const child = spawn(
    "wsl.exe",
    [
      "-d",
      WSL_DISTRO,
      "-e",
      "bash",
      "-c",
      `export PATH="$HOME/.local/bin:$PATH"; rm -f "$HOME/.yaci-cli/yaci-cli.pid"; exec "${yaciBin}" up --enable-yaci-store`,
    ],
    { stdio: "inherit" },
  );

  const shutdown = () => {
    stopWslYaci();
    try {
      child.kill();
    } catch {}
  };
  process.on("SIGINT", () => {
    shutdown();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    shutdown();
    process.exit(143);
  });
  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });
}

function cmdClean() {
  stopWslYaci();
  const clearCode = runSync(process.execPath, [
    resolve(devnetDir, "scripts", "set-env.mjs"),
    "--clear",
  ]);
  for (const target of [
    logPath,
    resolve(devnetDir, ".vitest-report.json"),
    defaultManifestPath,
    resolve(cip113Dir, "node_modules"),
  ]) {
    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
    }
  }
  console.log("Cleared devnet state and artifacts.");
  process.exit(clearCode);
}

function cmdStatus() {
  const wslOk = hasUbuntuWsl();
  const yaciBin = wslOk ? discoverWslYaci() : null;
  console.log(`Platform: ${process.platform}`);
  console.log(`WSL '${WSL_DISTRO}': ${wslOk ? "available" : "not found"}`);
  console.log(`WSL yaci-devkit: ${yaciBin ?? "not found"}`);
  console.log(
    `Issuer E2E entry (${issuerTestRel}): ${existsSync(issuerTestAbs) ? "present" : "not present yet"}`,
  );
}

const command = process.argv[2] ?? "test";
switch (command) {
  case "test":
    await cmdTest();
    break;
  case "test-issuer":
    await cmdTestIssuer();
    break;
  case "test-servicing":
    await cmdTestIssuer("src/servicing.integration.test.ts");
    break;
  case "test-cip113":
    await cmdTestCip113();
    break;
  case "dev":
    cmdDev();
    break;
  case "clean":
    cmdClean();
    break;
  case "status":
    cmdStatus();
    break;
  default:
    console.error(`Unknown command: ${command}`);
    process.exit(2);
}
