import type { Cip30WalletApi } from "@meshsdk/core";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("requests the quote and seller draft through the Preprod issuer API", async () => {
  vi.stubGlobal("window", { location: { pathname: "/preprod" } });
  const fetchMock = vi.fn(async (url: string) => {
    const data = url.endsWith("/draft/sale-id")
      ? { draftId: "sale-id", unsignedTx: "body", partialSign: true }
      : {};
    return Response.json(data);
  });
  vi.stubGlobal("fetch", fetchMock);
  const { fetchOfferingQuote, executeIssuerTx } = await import("./issuerClient");

  await fetchOfferingQuote({ quantity: "12" });
  await executeIssuerTx({
    buildRequest: {
      operation: "transfer_settle",
      params: { mode: "settle", policyId: "a".repeat(56), assetName: "Demo Note", amount: "1", toAddress: "" },
    },
    signingMode: "eternl",
    settlementDraftId: "sale-id",
    wallet: {
      getNetworkId: async () => 0,
      signTx: async () => "witness",
    } as unknown as Cip30WalletApi,
  });

  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/preprod/api/issuer/offering/quote",
    "/preprod/api/issuer/draft/sale-id",
    "/preprod/api/issuer/submit",
  ]);
});
