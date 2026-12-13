import { expect, test, vi } from "vitest";
import {
  parsePendingCreation,
  setupStepLabel,
  shouldClearPendingCreation,
} from "./Issuer";

vi.mock("./issuerClient", () => ({}));

test("restores pending setup with hashes saved by either submit response", () => {
  const previousHash = "a".repeat(64);
  const latestHash = "b".repeat(64);
  const pending = {
    id: "setup-id",
    next: "register_instrument",
    params: { assetName: "Example", initialSupply: "100", modules: { eligibilityRequired: true } },
    txHashes: [previousHash, latestHash],
  };

  expect(parsePendingCreation(JSON.stringify(pending))).toEqual(pending);
  expect(parsePendingCreation(JSON.stringify({
    ...pending,
    txHashes: [previousHash, { kind: "BuiltTx", txHash: latestHash, version: 1, built: {}, witnesses: [], delivered: true }],
  }))).toEqual(pending);
  expect(parsePendingCreation(JSON.stringify({
    ...pending,
    txHashes: [{ kind: "BuiltTx", txHash: {} }],
  }))).toBeUndefined();
});

test("restores the persisted finish-registration stage", () => {
  const hash = "c".repeat(64);
  const pending = {
    id: "setup-id",
    next: "finish_registration",
    params: { assetName: "Example", initialSupply: "100", modules: { eligibilityRequired: true } },
    txHashes: [hash],
  };

  expect(parsePendingCreation(JSON.stringify(pending))).toEqual(pending);
  expect(setupStepLabel("finish_registration")).toBe("Register instrument");
});

test("maps legacy register-instrument stage to Create settings", () => {
  expect(setupStepLabel("register_instrument")).toBe("Create settings");
  expect(setupStepLabel("register_rules")).toBe("Register rules");
});

test("clears pending setup when final registration omits legacy creation data", () => {
  const finishPending = {
    id: "setup-id",
    next: "finish_registration" as const,
    params: { assetName: "Example", initialSupply: "100", modules: { eligibilityRequired: true } },
    txHashes: ["c".repeat(64)],
  };
  expect(shouldClearPendingCreation(finishPending, { status: "submitted", txHash: "d".repeat(64) })).toBe(true);
  expect(shouldClearPendingCreation(finishPending, { instrument: {
    network: "preprod",
    policyId: "e".repeat(56),
    assetName: "Example",
    modules: [],
  } })).toBe(true);
});

test("does not invent completion for legacy register-instrument setup", () => {
  const legacyPending = {
    id: "setup-id",
    next: "register_instrument" as const,
    params: { assetName: "Example", initialSupply: "100", modules: { eligibilityRequired: true } },
    txHashes: ["f".repeat(64)],
  };
  expect(shouldClearPendingCreation(legacyPending, { status: "submitted", txHash: "1".repeat(64) })).toBe(false);
});
