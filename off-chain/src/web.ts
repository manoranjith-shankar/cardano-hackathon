import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { ISSUER_FACTORY_VERSION } from "./issuer.js";
import { loadEnv } from "./node.js";
import { loadPreprodConfig } from "./preprod.js";

const { values } = parseArgs({
  options: { network: { type: "string", default: "local" } },
});
const network = values.network;
if (network !== "local" && network !== "preprod") {
  throw new Error("Select --network local or --network preprod.");
}
const port = network === "local" ? 4173 : 4174;
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function indexerUrl(): URL {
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

async function chainGet<T>(path: string): Promise<T | undefined> {
  const url = new URL(path, indexerUrl());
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
  reason: "The reference app needs a verified CIP-113 deployment and wallet transaction adapter.",
};
const issuerConfig = {
  network,
  toolkitVersion: ISSUER_FACTORY_VERSION,
  capabilities: {
    create_issuer: disabled,
    inspect_instrument: disabled,
    issue_tokens: disabled,
    update_eligibility: disabled,
    transfer_settle: disabled,
  },
  modules: [
    { id: "eligibility", name: "Holder eligibility", version: "1", defaultEnabled: true, configurable: true },
    { id: "transfer-start", name: "Transfer start time", version: "1", configurable: true },
  ],
};

function staticFile(path: string) {
  if (path === "/" || path === "/issuer" || path === "/issuer/") {
    return { path: "/index.html", type: "text/html; charset=utf-8" };
  }
  if (/^\/assets\/[a-zA-Z0-9_-]+\.js$/.test(path)) return { path, type: "text/javascript; charset=utf-8" };
  if (/^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(path)) return { path, type: "text/css; charset=utf-8" };
}

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    if (!hosts.has(request.headers.host ?? "")) {
      throw new RequestError(403, "Open the reference app on localhost.");
    }
    if (request.method !== "GET") throw new RequestError(404, "Page not found.");

    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = staticFile(path);
    if (file) {
      const contents = await readFile(new URL(`../web/dist${file.path}`, import.meta.url));
      response.writeHead(200, { "Content-Type": file.type }).end(contents);
      return;
    }
    if (path === "/api/issuer/config") return json(response, 200, issuerConfig);
    if (path === "/api/status") {
      const block = await chainGet<{ height: number }>("blocks/latest");
      if (!block) throw new RequestError(503, "Waiting for an indexed block.");
      return json(response, 200, { network, height: block.height, serverWalletAvailable: false });
    }
    if (path.startsWith("/api/tx/")) {
      const hash = path.slice("/api/tx/".length);
      if (!/^[0-9a-f]{64}$/i.test(hash)) throw new RequestError(400, "Invalid transaction hash.");
      const tx = await chainGet<{ block_height: number }>(`txs/${hash}`);
      return json(response, 200, { blockHeight: tx?.block_height ?? null });
    }
    throw new RequestError(404, "Page not found.");
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 500;
    const message = error instanceof RequestError ? error.message : "The reference app could not complete the request.";
    json(response, status, { network, error: message });
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`Issuer Toolkit (${network}) at http://localhost:${port}`);
});
