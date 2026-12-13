# Ephemeral Yaci devnet lifecycle for `just test` and targeted integration tests.
#
# Starts a throwaway devnet, waits until its Blockfrost-compatible API,
# protocol parameters (including PlutusV3 cost models), and faucet are serving,
# runs the integration tests against it, then ALWAYS tears it down.
#
# Degrades gracefully when yaci-devkit is not installed, so CI without it stays
# green: the integration test then runs with no devnet and skips itself.
#
# Set CARDANO_INIT_REQUIRE_DEVNET=1 to turn every graceful skip into a hard
# failure. Set CARDANO_INIT_REQUIRE_ISSUER_E2E=1 to require the issuer test
# sources and shared blueprint when Yaci is available.
#
# Invoked via `sh scripts/devnet-test.sh [test|issuer|servicing|cip113]`.
set -eu

MODE="${1:-test}"
API_URL="http://localhost:8080/api/v1/"
ADMIN_URL="http://localhost:10000"
LOG=".yaci-devnet.log"
YACI_HOME_DIR="${YACI_HOME:-$HOME/.yaci-cli}"
YACI_PIDFILE="$YACI_HOME_DIR/yaci-cli.pid"
ISSUER_TEST_REL="src/issuer.integration.test.ts"
SERVICING_TEST_REL="src/servicing.integration.test.ts"

# Enforce the 108-byte Unix domain socket path limit (`sun_path`) on cardano-node.
SOCKET_PATH="$YACI_HOME_DIR/local-clusters/default/node/node.sock"
if [ "${#SOCKET_PATH}" -gt 107 ]; then
  echo "✗ YACI_HOME is too long for node.sock (${#SOCKET_PATH} > 107 bytes):"
  echo "  $SOCKET_PATH"
  echo "  Set YACI_HOME to a shorter directory and retry."
  exit 1
fi

find_yaci_devkit() {
  for dir in "$HOME/.local/bin" "$HOME/.local/share/yaci-devkit/node_modules/.bin"; do
    if [ -x "$dir/yaci-devkit" ]; then
      printf '%s\n' "$dir/yaci-devkit"
      return 0
    fi
  done
  if command -v yaci-devkit >/dev/null 2>&1; then
    command -v yaci-devkit
    return 0
  fi
  for candidate in /var/tmp/cardano-hackathon-local.*/node_modules/.bin/yaci-devkit; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

YACI_BIN="$(find_yaci_devkit || true)"

if [ -z "$YACI_BIN" ]; then
  if [ -n "${CARDANO_INIT_REQUIRE_DEVNET:-}" ]; then
    echo "✗ yaci-devkit is not installed, but CARDANO_INIT_REQUIRE_DEVNET is set."
    echo "  Install user-space: npm install --prefix \"\$HOME/.local/share/yaci-devkit\" @bloxbean/yaci-devkit@0.12.0"
    exit 1
  fi
  echo "• yaci-devkit not installed — running the test without a devnet (it will skip)."
  echo "  Install user-space for full integration tests:"
  echo "  npm install --prefix \"\$HOME/.local/share/yaci-devkit\" @bloxbean/yaci-devkit@0.12.0"
  exec node integration.test.mjs
fi

DEVNET_PID=""

any_alive() {
  for p in "$@"; do kill -0 "$p" 2>/dev/null && return 0; done
  return 1
}

process_tree() {
  ps -A -o pid= -o ppid= | awk -v root="$1" '
    { parent[$1] = $2 }
    END {
      keep[root] = 1
      do { n = 0; for (p in parent) if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; n++ } } while (n)
      for (p in keep) print p
    }'
}

stop_devnet() {
  [ -n "$DEVNET_PID" ] || return 0
  if kill -0 "-$DEVNET_PID" 2>/dev/null; then
    set -- "-$DEVNET_PID"
  else
    cli_pid=""
    if [ -f "$YACI_PIDFILE" ]; then
      cli_pid="$(cat "$YACI_PIDFILE" 2>/dev/null || true)"
      ps -p "$cli_pid" -o comm= 2>/dev/null | grep -q yaci-cli || cli_pid=""
    fi
    # shellcheck disable=SC2046
    set -- $(process_tree "$DEVNET_PID") ${cli_pid:+$(process_tree "$cli_pid")}
  fi
  [ "$#" -gt 0 ] || return 0
  kill -TERM "$@" 2>/dev/null || true
  waited=0
  while any_alive "$@" && [ "$waited" -lt 15 ]; do
    sleep 1
    waited=$((waited + 1))
  done
  kill -KILL "$@" 2>/dev/null || true
  pkill -TERM -f "$YACI_HOME_DIR/" 2>/dev/null || true
  pkill -KILL -f "$YACI_HOME_DIR/" 2>/dev/null || true
  if [ -f "$YACI_PIDFILE" ] && ! kill -0 "$(cat "$YACI_PIDFILE" 2>/dev/null || echo 0)" 2>/dev/null; then
    rm -f "$YACI_PIDFILE"
  fi
}

teardown() {
  status=${1:-$?}
  trap - EXIT INT TERM
  if [ "$status" -ne 0 ]; then
    echo "Recent devnet log:"
    tail -n 80 "$LOG" 2>/dev/null || true
  fi
  echo "Tearing down the ephemeral devnet ..."
  stop_devnet
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

echo "Starting ephemeral Yaci devnet ($YACI_BIN, logs: $LOG) ..."
rm -f "$YACI_PIDFILE"
YACI_ARGS=""
if [ -n "${YACI_HOME:-}" ]; then
  mkdir -p "$YACI_HOME_DIR"
  YACI_ARGS="-Dyaci.cli.home=$YACI_HOME_DIR"
fi

if command -v setsid >/dev/null 2>&1; then
  # shellcheck disable=SC2086
  nohup setsid "$YACI_BIN" $YACI_ARGS up --enable-yaci-store >"$LOG" 2>&1 &
else
  set -m 2>/dev/null || true
  # shellcheck disable=SC2086
  nohup "$YACI_BIN" $YACI_ARGS up --enable-yaci-store >"$LOG" 2>&1 &
  set +m 2>/dev/null || true
fi
DEVNET_PID=$!

echo "Waiting for the devnet node, indexer, cost models, and faucet (up to 180s) ..."
node -e "
const url = '${API_URL}blocks/latest';
const paramsUrl = '${API_URL}epochs/latest/parameters';
const adminUrl = '${ADMIN_URL}/local-cluster/api/admin/devnet/tip';
const faucetUrl = '${ADMIN_URL}/local-cluster/api/addresses/topup';
const probeAddress = 'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';
const deadline = Date.now() + 180000;
let firstHeight;
let chainReady = false;
let paramsReady = false;
let lastFaucet = 'no response';
const probe = async () => {
  try {
    if (!chainReady) {
      const [res, admin] = await Promise.all([
        fetch(url, { signal: AbortSignal.timeout(5000) }),
        fetch(adminUrl, { signal: AbortSignal.timeout(5000) }),
      ]);
      if (res.ok && admin.ok) {
        const block = await res.json();
        const { tips } = await admin.json();
        const tip = tips?.find((value) => value.nodeName === 'node-1');
        if (Number.isInteger(tip?.blockNumber) && tip.blockNumber >= 0 &&
            Number.isInteger(block.height) && block.height >= 0) {
          firstHeight ??= tip.blockNumber;
          chainReady = tip.blockNumber > firstHeight && block.height >= firstHeight;
        }
      }
    }
    if (chainReady && !paramsReady) {
      const pRes = await fetch(paramsUrl, { signal: AbortSignal.timeout(5000) });
      if (pRes.ok) {
        const params = await pRes.json();
        if (params?.cost_models_raw?.PlutusV3 || params?.cost_models?.PlutusV3) {
          paramsReady = true;
        }
      }
    }
    if (chainReady && paramsReady) {
      const res = await fetch(faucetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: probeAddress, adaAmount: 2 }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) process.exit(0);
      lastFaucet = 'HTTP ' + res.status + ' ' + (await res.text());
    }
  } catch (err) {
    if (chainReady) lastFaucet = String(err);
  }
  if (Date.now() > deadline) {
    console.error(chainReady
      ? 'timed out waiting for the devnet params/faucet (last response: ' + lastFaucet + ')'
      : 'timed out waiting for the devnet node and indexer');
    process.exit(1);
  }
  setTimeout(probe, 3000);
};
probe();
" || { echo "✗ Devnet did not become ready."; exit 1; }

INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" node integration.test.mjs

if [ "$MODE" = "cip113" ]; then
  if [ ! -d cip113/node_modules/@meshsdk/core ]; then
    npm --prefix cip113 install --no-fund --no-audit --loglevel=error
  fi
  INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" npx --prefix cip113 tsx cip113/bootstrap.ts
  exit $?
fi

case "$MODE" in
  test) set -- "$ISSUER_TEST_REL" "$SERVICING_TEST_REL" ;;
  issuer) set -- "$ISSUER_TEST_REL" ;;
  servicing) set -- "$SERVICING_TEST_REL" ;;
  *) echo "Unknown devnet test mode: $MODE"; exit 1 ;;
esac

if [ ! -f ../blueprint/plutus.json ]; then
  echo "Issuer integration blueprint missing. Run just build-on-chain."
  if [ -n "${CARDANO_INIT_REQUIRE_ISSUER_E2E:-}${CARDANO_INIT_REQUIRE_DEVNET:-}" ]; then exit 1; fi
  exit 0
fi
for test_path in "$@"; do
  if [ -f "../off-chain/$test_path" ]; then continue; fi
  echo "Issuer integration source missing: ../off-chain/$test_path"
  if [ -n "${CARDANO_INIT_REQUIRE_ISSUER_E2E:-}${CARDANO_INIT_REQUIRE_DEVNET:-}" ]; then exit 1; fi
  exit 0
done
if [ ! -d ../off-chain/node_modules/vitest ]; then
  npm --prefix ../off-chain ci --no-fund --no-audit
fi
if [ ! -d cip113/node_modules/@meshsdk/core ]; then
  npm --prefix cip113 install --no-fund --no-audit --loglevel=error
fi

export INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL"
export CIP113_DEPLOYMENT_PATH="${CIP113_DEPLOYMENT_PATH:-$PWD/.cip113-deployment.json}"
npx --prefix cip113 tsx cip113/bootstrap.ts
echo "Running $* against the live Yaci devnet ..."
npm --prefix ../off-chain run bundle-blueprint
(cd ../off-chain && npx vitest run "$@" --no-file-parallelism --reporter=verbose)
