import { describe, expect, test } from "vitest";
import {
  buildServicingParams,
  generateRandomSaltHex,
  parseLineList,
  type ServicingFormSnapshot,
} from "./ServicingPanel";

function baseSnapshot(overrides: Partial<ServicingFormSnapshot> = {}): ServicingFormSnapshot {
  return {
    action: "checkpoint_attach",
    instrument: { policyId: "a".repeat(56), assetName: "Harbor Note", settingsNft: "b".repeat(56) + "73657474696e6773" },
    authoritySeed: `${"1".repeat(64)}#0`,
    checkpointAdministrator: "",
    checkpointName: "c".repeat(64),
    checkpointSeed: "",
    settingsAction: "auto",
    newTermsHash: "d".repeat(64),
    newTransferStartTime: "",
    applyDelay: "0",
    publishSeed: "",
    blockHash: "e".repeat(64),
    explicitHolders: [{ holder: "f".repeat(56), units: "10" }],
    distributionSeed: `${"2".repeat(64)}#1`,
    paymentUnit: "lovelace",
    gross: "5000000",
    distributionDeadline: "2026-12-31T00:00:00Z",
    reclaimAddress: "addr_test1qqreclaim",
    withholdingAddress: "addr_test1qqwithhold",
    distributionExclusions: "",
    withholdingRules: [{ holder: "f".repeat(56), basisPoints: "1000" }],
    claimHolder: "",
    claimRecipient: "",
    voteSeed: `${"3".repeat(64)}#0`,
    proposalHash: "9".repeat(64),
    choices: "3",
    opensAt: "2026-12-13T12:00:00Z",
    voteDeadline: "2026-12-14T12:00:00Z",
    revealDeadline: "2026-12-15T12:00:00Z",
    voteHolder: "",
    voteChoice: "1",
    voteSalt: "8".repeat(64),
    voteDigest: "",
    vestingSeed: `${"4".repeat(64)}#2`,
    vestingAdministrator: "",
    beneficiary: "addr_test1qqbeneficiary",
    reserve: "addr_test1qqreserve",
    vestingAmount: "100",
    startsAt: "2026-12-13T00:00:00Z",
    cliff: "2026-12-14T00:00:00Z",
    endsAt: "2026-12-30T00:00:00Z",
    revocable: true,
    addRecipientsToEligibility: true,
    vestingFromAddress: "",
    releaseQuantity: "25",
    redemptionQuantity: "5",
    redemptionHolderAddress: "",
    redemptionRecipientAddress: "",
    redemptionIssuerAddress: "",
    ...overrides,
  };
}

describe("ServicingPanel helpers", () => {
  test("generateRandomSaltHex produces 64-char hex 32-byte salt", () => {
    const salt1 = generateRandomSaltHex();
    const salt2 = generateRandomSaltHex();
    expect(salt1).toMatch(/^[0-9a-f]{64}$/);
    expect(salt2).toMatch(/^[0-9a-f]{64}$/);
    expect(salt1).not.toBe(salt2);
  });

  test("parseLineList splits commas and newlines cleanly", () => {
    expect(parseLineList("addr_test1a, addr_test1b\n  addr_test1c \n")).toEqual([
      "addr_test1a",
      "addr_test1b",
      "addr_test1c",
    ]);
  });

  test("buildServicingParams constructs explicit checkpoint, distribution, commit-reveal vote, vesting, and redemption payloads", () => {
    const cpExplicit = buildServicingParams(baseSnapshot({ action: "checkpoint_publish" }));
    expect(cpExplicit).toMatchObject({
      action: "checkpoint_publish",
      blockHash: "e".repeat(64),
      holders: [{ holder: "f".repeat(56), units: "10" }],
    });

    const distClaim = buildServicingParams(baseSnapshot({ action: "distribution_claim" }));
    expect(distClaim).toMatchObject({
      action: "distribution_claim",
      paymentUnit: "lovelace",
      gross: "5000000",
      withholding: [{ holder: "f".repeat(56), basisPoints: 1000 }],
    });

    const voteCommit = buildServicingParams(baseSnapshot({ action: "vote_commit" }));
    expect(voteCommit).toMatchObject({
      action: "vote_commit",
      choices: 3,
      choice: 1,
      salt: "8".repeat(64),
      revealDeadline: "2026-12-15T12:00:00Z",
    });

    const vestAttach = buildServicingParams(baseSnapshot({ action: "vesting_attach" }));
    expect(vestAttach).toMatchObject({
      action: "vesting_attach",
      amount: "100",
      revocable: true,
      addRecipientsToEligibility: true,
    });

    const redeem = buildServicingParams(baseSnapshot({ action: "redemption_redeem" }));
    expect(redeem).toEqual({
      action: "redemption_redeem",
      policyId: "a".repeat(56),
      assetName: "Harbor Note",
      settingsNft: "b".repeat(56) + "73657474696e6773",
      quantity: "5",
    });
  });
});
