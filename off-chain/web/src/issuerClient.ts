import type { Cip30WalletApi } from "@meshsdk/core";
import { checkTestnet, readEternl, walletErrorCode } from "./eternl";
import type {
  InspectInstrumentQuery,
  IssuerBuildRequest,
  IssuerBuildResponse,
  IssuerConfigResponse,
  IssuerSubmitRequest,
  IssuerSubmitResponse,
  SigningMode,
} from "./issuerProtocol";

export type ExecutionStage = "reading_wallet" | "building" | "signing" | "submitting";

export class IssuerTransportError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly unavailable?: boolean,
  ) {
    super(message);
    this.name = "IssuerTransportError";
  }
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown> | undefined> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new IssuerTransportError("Issuer API server is unreachable.", undefined, true);
  }

  const data = await parseJsonSafe(response);
  if (!response.ok) {
    const serverMessage = typeof data?.error === "string" ? data.error : undefined;
    if (response.status === 404) {
      throw new IssuerTransportError(
        serverMessage ?? "Issuer API route is not implemented yet on this server (404).",
        404,
        true,
      );
    }
    throw new IssuerTransportError(
      serverMessage ?? `Issuer API request failed (${response.status}).`,
      response.status,
      response.status >= 500,
    );
  }

  if (!data) {
    throw new IssuerTransportError("Issuer API returned an unexpected non-JSON response.", response.status, true);
  }
  return data as T;
}

export function buildConfigUrl(query?: InspectInstrumentQuery): string {
  if (!query) return "/api/issuer/config";
  const params = new URLSearchParams();
  if (query.policyId?.trim()) params.set("policyId", query.policyId.trim());
  if (query.assetName?.trim()) params.set("assetName", query.assetName.trim());
  if (query.settingsNft?.trim()) params.set("settingsNft", query.settingsNft.trim());
  if (query.instrumentId?.trim()) params.set("instrumentId", query.instrumentId.trim());
  const qs = params.toString();
  return qs ? `/api/issuer/config?${qs}` : "/api/issuer/config";
}

export async function fetchIssuerConfig(
  query?: InspectInstrumentQuery,
  signal?: AbortSignal,
): Promise<IssuerConfigResponse> {
  return fetchJson<IssuerConfigResponse>(buildConfigUrl(query), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal,
  });
}

export async function buildIssuerTx(payload: IssuerBuildRequest): Promise<IssuerBuildResponse> {
  return fetchJson<IssuerBuildResponse>("/api/issuer/build", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function submitIssuerTx(payload: IssuerSubmitRequest): Promise<IssuerSubmitResponse> {
  return fetchJson<IssuerSubmitResponse>("/api/issuer/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
}

export interface ExecuteIssuerTxOptions {
  buildRequest:
    | Omit<Extract<IssuerBuildRequest, { operation: "create_issuer" }>, "signingMode" | "wallet">
    | Omit<Extract<IssuerBuildRequest, { operation: "issue_tokens" }>, "signingMode" | "wallet">
    | Omit<Extract<IssuerBuildRequest, { operation: "update_eligibility" }>, "signingMode" | "wallet">
    | Omit<Extract<IssuerBuildRequest, { operation: "transfer_settle" }>, "signingMode" | "wallet">;
  signingMode: SigningMode;
  wallet?: Cip30WalletApi;
  signerRole?: string;
  additionalWitnesses?: string[];
  onStage?: (stage: ExecutionStage) => void;
}

export interface ExecuteIssuerTxResult {
  build: IssuerBuildResponse;
  submit: IssuerSubmitResponse;
}

export async function executeIssuerTx(options: ExecuteIssuerTxOptions): Promise<ExecuteIssuerTxResult> {
  const { buildRequest, signingMode, wallet, signerRole, additionalWitnesses, onStage } = options;

  if (signingMode === "eternl") {
    if (!wallet) {
      throw new Error("Connect Eternl before building and signing an issuer transaction.");
    }
    onStage?.("reading_wallet");
    const payer = await readEternl(wallet);
    if (payer.utxos.length === 0) {
      throw new Error("Your connected Eternl wallet has no spendable testnet UTxOs.");
    }

    onStage?.("building");
    const fullBuildRequest = {
      ...buildRequest,
      signingMode: "eternl",
      wallet: payer,
    } as IssuerBuildRequest;
    const built = await buildIssuerTx(fullBuildRequest);
    if (!built.draftId || !built.unsignedTx) {
      throw new IssuerTransportError("Build response is missing draftId or unsignedTx.");
    }

    await checkTestnet(wallet);
    onStage?.("signing");
    let witnesses: string;
    try {
      witnesses = await wallet.signTx(built.unsignedTx, Boolean(built.partialSign));
    } catch (error) {
      if (walletErrorCode(error) === 2) {
        throw new Error("You declined the transaction in Eternl.");
      }
      throw error;
    }

    onStage?.("submitting");
    const submitted = await submitIssuerTx({
      draftId: built.draftId,
      operation: buildRequest.operation,
      signingMode: "eternl",
      witnesses,
      additionalWitnesses: additionalWitnesses?.filter((w) => w.trim().length > 0),
      signerRole,
    });
    return { build: built, submit: submitted };
  }

  onStage?.("building");
  const fullBuildRequest = {
    ...buildRequest,
    signingMode: "server",
  } as IssuerBuildRequest;
  const built = await buildIssuerTx(fullBuildRequest);
  if (!built.draftId) {
    throw new IssuerTransportError("Build response is missing draftId.");
  }

  onStage?.("submitting");
  const submitted = await submitIssuerTx({
    draftId: built.draftId,
    operation: buildRequest.operation,
    signingMode: "server",
    additionalWitnesses: additionalWitnesses?.filter((w) => w.trim().length > 0),
    signerRole,
  });
  return { build: built, submit: submitted };
}
