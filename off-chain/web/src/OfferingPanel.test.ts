import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("./issuerClient", () => ({
  fetchOfferingQuote: vi.fn(),
}));

import OfferingPanel, {
  buildDemoOfferingTerms,
  buildOfferingParams,
  DEMO_TREASURY_ADDRESS,
  displayUsdcx,
  microUsdcx,
  parseAccreditedHolders,
  PREPROD_USDCX_ASSET_NAME_HEX,
  PREPROD_USDCX_POLICY_ID,
  readOfferingTerms,
  utcTimestamp,
  type OfferingTerms,
} from "./OfferingPanel";

function baseTerms(overrides: Partial<OfferingTerms> = {}): OfferingTerms {
  return {
    seed: `${"A".repeat(64)}#2`,
    administrator: "B".repeat(56),
    reserve: "C".repeat(56),
    treasury: "addr_test1qqtreasuryaddress0000000000000000000000000000000000",
    startsAt: "2026-12-01T00:00:00Z ",
    endsAt: " 2027-01-31T00:00:00Z",
    tiers: "10, 1\n10, 2.500000",
    minimum: "1",
    investorLimit: "10",
    ...overrides,
  };
}

const instrument = {
  policyId: "d".repeat(56),
  assetName: "Harbor Note",
  settingsNft: "e".repeat(56) + "73657474696e6773",
};

describe("OfferingPanel helpers", () => {
  test("converts between USDCx display strings and micro-USDCx integers", () => {
    expect(microUsdcx("1")).toBe("1000000");
    expect(microUsdcx("2.5")).toBe("2500000");
    expect(microUsdcx("0.000001")).toBe("1");
    expect(displayUsdcx("14000000")).toBe("14.000000");
    expect(displayUsdcx("2500000")).toBe("2.500000");
    expect(() => microUsdcx("1.1234567")).toThrow(/six decimal places/);
  });

  test("parses trimmed UTC timestamps and imports offering descriptors case-insensitively", () => {
    expect(utcTimestamp(" 2027-01-01T00:00:00Z ")).toBe(Date.parse("2027-01-01T00:00:00Z"));
    expect(() => utcTimestamp("2027-01-01T00:00:00")).toThrow(/ending in Z/);

    const exported = JSON.stringify({
      policyId: "D".repeat(56),
      terms: baseTerms(),
    });
    expect(readOfferingTerms(exported, instrument.policyId)).toEqual(baseTerms());
    expect(() => readOfferingTerms(JSON.stringify({ policyId: "f".repeat(56), terms: baseTerms() }), instrument.policyId)).toThrow();
  });

  test("buildOfferingParams builds Create offering (attach) payload and validates terms", () => {
    const payload = buildOfferingParams({
      instrument,
      terms: baseTerms(),
      action: "attach",
    });
    expect(payload).toEqual({
      ...instrument,
      action: "attach",
      seed: { txHash: "a".repeat(64), outputIndex: 2 },
      administrator: "b".repeat(56),
      reserve: "c".repeat(56),
      treasury: "addr_test1qqtreasuryaddress0000000000000000000000000000000000",
      startsAt: Date.parse("2026-12-01T00:00:00Z"),
      endsAt: Date.parse("2027-01-31T00:00:00Z"),
      tiers: [
        { capacity: "10", price: "1000000" },
        { capacity: "10", price: "2500000" },
      ],
      minimum: "1000000",
      investorLimit: "10000000",
    });

    expect(() =>
      buildOfferingParams({
        instrument,
        terms: baseTerms({ startsAt: "2027-02-01T00:00:00Z", endsAt: "2027-01-31T00:00:00Z" }),
        action: "attach",
      }),
    ).toThrow(/after the sale start time/);

    expect(() =>
      buildOfferingParams({
        instrument,
        terms: baseTerms({ tiers: "10, 0" }),
        action: "attach",
      }),
    ).toThrow(/tier price must be positive/);

    expect(() =>
      buildOfferingParams({
        instrument,
        terms: baseTerms({ minimum: "0" }),
        action: "attach",
      }),
    ).toThrow(/Minimum investment must be positive/);
  });

  test("buildOfferingParams builds Quote purchase and Buy units payloads", () => {
    const quotePayload = buildOfferingParams({
      instrument,
      terms: baseTerms(),
      action: "buy",
      quantity: " 12 ",
      forQuote: true,
    });
    expect(quotePayload).toMatchObject({
      policyId: instrument.policyId,
      action: "buy",
      quantity: "12",
    });
    expect("maxCost" in quotePayload).toBe(false);

    const buyPayload = buildOfferingParams({
      instrument,
      terms: baseTerms(),
      action: "buy",
      quantity: "12",
      maxCost: "14.000000",
    });
    expect(buyPayload).toMatchObject({
      policyId: instrument.policyId,
      action: "buy",
      quantity: "12",
      maxCost: "14000000",
    });

    expect(() =>
      buildOfferingParams({
        instrument,
        terms: baseTerms(),
        action: "buy",
        quantity: "0",
        forQuote: true,
      }),
    ).toThrow(/positive whole number/);

    expect(() =>
      buildOfferingParams({
        instrument,
        terms: baseTerms(),
        action: "buy",
        quantity: "12",
        maxCost: "0",
      }),
    ).toThrow(/Maximum payment must be positive/);
  });

  test("buildDemoOfferingTerms produce valid Preprod demo terms with requested treasury and short window", () => {
    const expectedPaymentHash = "4c1e09cd767b35247e6055a994749c9dc9018451e6d5c2e04cbd35fb";
    const expectedStakeHash = "042c356ccc8a6be61dec55ee95cb68a4cf82dc5de1a110795361aa15";
    const fixedNow = Date.parse("2026-12-13T15:00:00.250Z");
    const demoSeed = `${"f".repeat(64)}#3`;
    const demo = buildDemoOfferingTerms({
      demoPaymentKeyHash: expectedPaymentHash,
      demoStakeKeyHash: expectedStakeHash,
      demoSeed,
      now: fixedNow,
    });
    expect(demo.missingSeed).toBe(false);
    expect(demo.missingPaymentKey).toBe(false);
    expect(demo.missingStakeKey).toBe(false);
    expect(demo.terms).toEqual({
      seed: demoSeed,
      administrator: expectedPaymentHash,
      reserve: expectedStakeHash,
      treasury: "addr_test1qpxpuzwdwean2fr7vp26n9r5njwujqvy28ndtshqfj7nt7cy9s6keny2d0npmmz4a62uk69ye7pdch0p5yg8j5mp4g2s4pcmmy",
      startsAt: "2026-12-13T15:02:01Z",
      endsAt: "2026-12-13T15:12:01Z",
      tiers: "10, 1\n10, 2",
      minimum: "1",
      investorLimit: "10",
    });

    const params = buildOfferingParams({ instrument, terms: demo.terms, action: "attach" });
    expect(params.treasury).toBe(DEMO_TREASURY_ADDRESS);
    expect(params.endsAt - params.startsAt).toBe(10 * 60_000);
    expect(params.tiers).toEqual([
      { capacity: "10", price: "1000000" },
      { capacity: "10", price: "2000000" },
    ]);
  });

  test("parseAccreditedHolders normalizes stake hashes and passes Preprod addresses for server validation", () => {
    const hash = "A".repeat(56);
    expect(parseAccreditedHolders(`${hash}, ${DEMO_TREASURY_ADDRESS}\n${hash.toLowerCase()}`)).toEqual([
      "a".repeat(56),
      DEMO_TREASURY_ADDRESS,
    ]);
    expect(parseAccreditedHolders("")).toEqual([]);
    expect(() => parseAccreditedHolders("not-a-hash")).toThrow(/56-character stake key hashes/);

    const accreditPayload = buildOfferingParams({
      instrument,
      terms: baseTerms(),
      action: "accredit",
      accredited: DEMO_TREASURY_ADDRESS,
    });
    expect(accreditPayload).toMatchObject({
      action: "accredit",
      holders: [DEMO_TREASURY_ADDRESS],
    });
  });

  test("OfferingPanel enables Fill test values only when demoEnabled is true and documents USDCx and accreditation", () => {
    const baseProps = {
      instrument,
      enabled: true,
      canQuote: true,
      busy: false,
      run: async () => {},
    };

    const withoutDemo = renderToStaticMarkup(createElement(OfferingPanel, baseProps));
    expect(withoutDemo).toMatch(/<button[^>]*disabled=""[^>]*>Fill test values<\/button>/);
    expect(withoutDemo).toContain(PREPROD_USDCX_POLICY_ID);
    expect(withoutDemo).toContain(PREPROD_USDCX_ASSET_NAME_HEX);
    expect(withoutDemo).toContain("Non-accredited vs. accredited buyers");

    const disabledDemo = renderToStaticMarkup(createElement(OfferingPanel, { ...baseProps, demoEnabled: false }));
    expect(disabledDemo).toMatch(/<button[^>]*disabled=""[^>]*>Fill test values<\/button>/);

    const enabledDemo = renderToStaticMarkup(createElement(OfferingPanel, { ...baseProps, demoEnabled: true }));
    expect(enabledDemo).toMatch(/<button[^>]*>Fill test values<\/button>/);
    expect(enabledDemo).not.toMatch(/<button[^>]*disabled=""[^>]*>Fill test values<\/button>/);

    const busyDemo = renderToStaticMarkup(createElement(OfferingPanel, { ...baseProps, demoEnabled: true, busy: true }));
    expect(busyDemo).toMatch(/<button[^>]*disabled=""[^>]*>Fill test values<\/button>/);
  });
});
