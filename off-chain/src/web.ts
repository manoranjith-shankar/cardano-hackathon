import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { ISSUER_FACTORY_VERSION } from "./issuer.js";
import { loadEnv } from "./node.js";
import { loadPreprodConfig } from "./preprod.js";
import { buildPreprodIssuer, getPreprodSettlementDraft, inspectPreprodInstrument, IssuerRequestError, listPreprodOfferings, listPreprodOwnedInstruments, preprodIssuerConfig, quotePreprodOffering, submitPreprodIssuer } from "./preprod-issuer.js";
import { PreprodServicingError } from "./preprod-servicing.js";
import { PreprodInputError } from "./preprod-actions.js";

const standalone = !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const { values } = parseArgs({
  args: standalone ? process.argv.slice(2) : [],
  options: { network: { type: "string", default: "local" } },
});
type WorkspaceNetwork = "local" | "preprod";
if (values.network !== "local" && values.network !== "preprod") {
  throw new Error("Select --network local or --network preprod.");
}
const defaultNetwork: WorkspaceNetwork = values.network;
const port = defaultNetwork === "local" ? 4173 : 4174;
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function indexerUrl(network: WorkspaceNetwork): URL {
  if (network === "preprod") {
    const config = loadPreprodConfig();
    if (!config.ok) throw new RequestError(503, config.issue);
    return new URL(config.provider.url);
  }
  const result = loadEnv();
  if (!result.ok || result.env.provider.kind !== "yaci") {
    throw new RequestError(503, "Start the local Yaci devnet to check transaction confirmations.");
  }
  const url = new URL(result.env.provider.url);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new RequestError(503, "The local reference app requires a loopback indexer.");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

async function chainGet<T>(network: WorkspaceNetwork, path: string): Promise<T | undefined> {
  const url = new URL(path, indexerUrl(network));
  const response = await fetch(url, { signal: AbortSignal.timeout(5500), redirect: "error" }).catch(() => {
    throw new RequestError(503, "The configured indexer is unavailable.");
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new RequestError(503, "The configured indexer returned an error.");
  return await response.json() as T;
}

const disabled = {
  enabled: false,
  status: "unavailable",
  reason: "Switch the workspace to Cardano Preprod to build and submit these transactions.",
};
const issuerConfig = {
  toolkitVersion: ISSUER_FACTORY_VERSION,
  capabilities: {
    create_issuer: disabled,
    inspect_instrument: disabled,
    issue_tokens: disabled,
    mint_test_usdcx: disabled,
    update_eligibility: disabled,
    transfer_settle: disabled,
    offering: disabled,
    servicing: disabled,
  },
  modules: [
    { id: "eligibility", name: "Holder eligibility", version: "1", defaultEnabled: true, configurable: true },
    { id: "transfer-start", name: "Transfer start time", version: "1", configurable: true },
  ],
};

function staticFile(path: string) {
  if (
    path === "/" ||
    path === "/issuer" ||
    path === "/issuer/" ||
    path === "/create" ||
    path === "/find" ||
    path === "/issue" ||
    path === "/holders" ||
    path === "/transfers" ||
    path === "/offerings" ||
    path === "/servicing" ||
    path === "/help"
  ) {
    return { path: "/index.html", type: "text/html; charset=utf-8" };
  }
  if (/^\/assets\/[a-zA-Z0-9_-]+\.js$/.test(path)) return { path, type: "text/javascript; charset=utf-8" };
  if (/^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(path)) return { path, type: "text/css; charset=utf-8" };
}

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new RequestError(415, "Send this request as JSON.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 524288) throw new RequestError(413, "Wallet data exceeds the allowed size.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {
    throw new RequestError(400, "The request contains invalid JSON.");
  }
}

function transactionError(error: unknown) {
  if (error instanceof RequestError || error instanceof IssuerRequestError) return error;
  if (error instanceof PreprodServicingError) return new RequestError(error.status, error.message);
  if (error instanceof PreprodInputError) return new RequestError(400, error.message);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  switch (code) {
    case "INSUFFICIENT_FUNDS":
    case "INSUFFICIENT_COLLATERAL":
      return new RequestError(422, "The wallet needs more available test ADA for this step or its collateral.");
    case "EVALUATION_FAILED":
      return new RequestError(422, "Preprod could not validate this transaction. Check the current instrument and wallet state.");
    default:
      return new RequestError(503, "The issuer service could not prepare or submit this transaction. Refresh Preprod state and try again.");
  }
}

export async function handleWorkspace(request: IncomingMessage, response: ServerResponse, hosted = false) {
  let network: WorkspaceNetwork = hosted ? "preprod" : defaultNetwork;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    if (!hosted && !hosts.has(request.headers.host ?? "")) {
      throw new RequestError(403, "Open the reference app on localhost.");
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    let path = url.pathname;
    if (hosted && path === "/api/workspace") {
      path = `/api/${url.searchParams.get("workspacePath") ?? ""}`;
      url.searchParams.delete("workspacePath");
    }
    const prefix = /^\/(local|preprod)(?=\/|$)/.exec(path);
    if (prefix) {
      network = prefix[1] === "preprod" ? "preprod" : "local";
      path = path.slice(prefix[0].length) || "/";
    }
    if (hosted && network === "local") throw new RequestError(503, "Use Preprod on the hosted workspace. Local requires a Yaci devnet.");
    if (request.method === "POST" && network === "preprod" &&
        ["/api/issuer/build", "/api/issuer/submit", "/api/issuer/offering/quote", "/api/issuer/instruments/owned"].includes(path)) {
      const scheme = hosted ? "https" : "http";
      if (request.headers.origin !== `${scheme}://${request.headers.host}`) {
        throw new RequestError(403, "Open the workspace directly to build or submit a transaction.");
      }
      const body = await readJson(request);
      try {
        if (path.endsWith("/owned")) return json(response, 200, await listPreprodOwnedInstruments(body));
        const result = path.endsWith("/build") ? await buildPreprodIssuer(body)
          : path.endsWith("/quote") ? await quotePreprodOffering(body) : await submitPreprodIssuer(body);
        return json(response, 200, result);
      } catch (error) { throw transactionError(error); }
    }
    if (request.method !== "GET") throw new RequestError(404, "Page not found.");
    if (network === "preprod" && path === "/api/issuer/offerings") {
      try { return json(response, 200, await listPreprodOfferings(url.searchParams)); }
      catch (error) { throw transactionError(error); }
    }
    const draft = /^\/api\/issuer\/draft\/([0-9a-f-]{36})$/.exec(path);
    if (network === "preprod" && draft) {
      try { return json(response, 200, await getPreprodSettlementDraft(draft[1])); }
      catch (error) { throw transactionError(error); }
    }

    const file = hosted ? undefined : staticFile(path);
    if (file) {
      const contents = await readFile(new URL(`../web/dist${file.path}`, import.meta.url));
      response.writeHead(200, { "Content-Type": file.type }).end(contents);
      return;
    }
    if (path === "/api/issuer/config") {
      if (network === "local") return json(response, 200, { ...issuerConfig, network });
      const deployment = await preprodIssuerConfig().then(
        core => ({ core }),
        (error: unknown) => ({ reason: transactionError(error).message }),
      );
      if (!("core" in deployment)) {
        const unavailable = { ...disabled, reason: deployment.reason };
        return json(response, 200, {
          ...issuerConfig, network,
          capabilities: Object.fromEntries(Object.keys(issuerConfig.capabilities).map(key => [key, unavailable])),
        });
      }
      const enabled = { enabled: true, status: "available" };
      const inspectedInstrument = await inspectPreprodInstrument(url.searchParams).catch(error => { throw transactionError(error); });
      return json(response, 200, {
        ...issuerConfig, network, coreDeployment: deployment.core, inspectedInstrument,
        capabilities: {
          ...issuerConfig.capabilities, create_issuer: enabled, inspect_instrument: enabled, issue_tokens: enabled,
          mint_test_usdcx: enabled,
          update_eligibility: { ...enabled, supportedModes: ["propose", "apply"] },
          transfer_settle: { ...enabled, supportedModes: ["transfer", "settle"] },
          offering: enabled,
          servicing: enabled,
        },
      });
    }
    if (path === "/api/status") {
      const block = await chainGet<{ height: number; hash: string }>(network, "blocks/latest");
      if (!block) throw new RequestError(503, "Waiting for an indexed block.");
      return json(response, 200, { network, height: block.height, blockHash: block.hash, serverWalletAvailable: false });
    }
    if (path.startsWith("/api/tx/")) {
      const hash = path.slice("/api/tx/".length);
      if (!/^[0-9a-f]{64}$/i.test(hash)) throw new RequestError(400, "Invalid transaction hash.");
      const tx = await chainGet<{ block_height: number; valid_contract?: boolean }>(network, `txs/${hash}`);
      return json(response, 200, { blockHeight: tx?.block_height ?? null, valid: tx?.valid_contract });
    }
    throw new RequestError(404, "Page not found.");
  } catch (error) {
    const known = error instanceof RequestError || error instanceof IssuerRequestError;
    const status = known ? error.status : 500;
    const message = known ? error.message : "The reference app could not complete the request.";
    json(response, status, { network, error: message });
  }
}

if (standalone) createServer((request, response) => void handleWorkspace(request, response)).listen(port, "127.0.0.1", () => {
  console.log(`Issuer Toolkit at http://localhost:${port} (default: ${defaultNetwork})`);
});
