import { useEffect, useState, type FormEvent } from "react";
import { fetchOfferingQuote, fetchOfferings, type AvailableOffering } from "./issuerClient";

export interface OfferingPanelProps {
  instrument: { policyId: string; assetName: string; settingsNft?: string };
  enabled: boolean;
  canQuote: boolean;
  busy: boolean;
  demoEnabled?: boolean;
  demoPaymentKeyHash?: string;
  demoStakeKeyHash?: string;
  demoSeed?: string;
  run: (operation: "offering", params: Record<string, unknown>) => Promise<string | void>;
}

export const PREPROD_USDCX_POLICY_ID = "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66";
export const PREPROD_USDCX_ASSET_NAME_HEX = "5553444378";
export const PREPROD_USDCX_UNIT = `${PREPROD_USDCX_POLICY_ID}${PREPROD_USDCX_ASSET_NAME_HEX}`;
export const USDCX_DECIMALS = 6;
export const DEMO_TREASURY_ADDRESS =
  "addr_test1qpxpuzwdwean2fr7vp26n9r5njwujqvy28ndtshqfj7nt7cy9s6keny2d0npmmz4a62uk69ye7pdch0p5yg8j5mp4g2s4pcmmy";

const DEMO_START_OFFSET_MS = 2 * 60_000;
const DEMO_END_OFFSET_MS = 12 * 60_000;
const MAX_ACCREDITED_HOLDERS = 64;

const actions = {
  attach: "Create offering",
  fund: "Fund escrow",
  activate: "Activate",
  buy: "Buy units",
  pause: "Pause",
  resume: "Resume",
  accredit: "Update accreditation",
  finalize: "Finalize",
} as const;
export type OfferingAction = keyof typeof actions;
export type OfferingTerms = {
  paymentPolicyId?: string;
  seed: string; administrator: string; reserve: string; treasury: string;
  startsAt: string; endsAt: string; tiers: string; minimum: string; investorLimit: string;
};
type Action = OfferingAction;
type Terms = OfferingTerms;
const initialTerms: Terms = {
  seed: "", administrator: "", reserve: "", treasury: "", startsAt: "", endsAt: "",
  tiers: "10, 1\n10, 2", minimum: "1", investorLimit: "10",
};
const termFields: { key: Exclude<keyof Terms, "tiers">; label: string; placeholder?: string }[] = [
  { key: "paymentPolicyId", label: "Custom test USDCx policy ID (optional)", placeholder: "Blank uses official Preprod USDCx" },
  { key: "seed", label: "Reserved offering output", placeholder: "Transaction hash#index" },
  { key: "administrator", label: "Administrator payment key hash" },
  { key: "reserve", label: "Reserve stake key hash" },
  { key: "treasury", label: "Treasury payment address", placeholder: "addr_test1…" },
  { key: "startsAt", label: "Sale starts (UTC)", placeholder: "2027-01-01T00:00:00Z" },
  { key: "endsAt", label: "Sale ends (UTC)", placeholder: "2027-01-31T00:00:00Z" },
  { key: "minimum", label: "Minimum investment (USDCx)" },
  { key: "investorLimit", label: "Cumulative limit for non-accredited buyers (USDCx)" },
];

export function microUsdcx(value: string) {
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) throw new Error("Use a USDCx amount with up to six decimal places.");
  return (BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0") || "0")).toString();
}

export function utcTimestamp(value: string) {
  const trimmed = value.trim();
  const millis = Date.parse(trimmed);
  if (!trimmed.endsWith("Z") || !Number.isSafeInteger(millis) || millis < 0) {
    throw new Error("Enter both sale dates as UTC timestamps ending in Z.");
  }
  return millis;
}

export function readOfferingTerms(descriptor: string, policyId: string): Terms {
  const value: unknown = JSON.parse(descriptor);
  if (!value || typeof value !== "object" || !("policyId" in value) ||
      typeof value.policyId !== "string" || value.policyId.toLowerCase() !== policyId.trim().toLowerCase() ||
      !("terms" in value) || !value.terms || typeof value.terms !== "object") throw Error();
  const data = value.terms as Record<string, unknown>;
  if (Object.keys(initialTerms).some(key => typeof data[key] !== "string")) throw Error();
  const terms = Object.fromEntries(Object.keys(initialTerms).map(key => [key, data[key]])) as Terms;
  if (data.paymentPolicyId !== undefined) {
    if (typeof data.paymentPolicyId !== "string" ||
        (data.paymentPolicyId && !/^[a-f0-9]{56}$/i.test(data.paymentPolicyId))) throw Error();
    terms.paymentPolicyId = data.paymentPolicyId;
  }
  return terms;
}

export function formatUtcIsoSeconds(millis: number): string {
  return new Date(millis).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function buildDemoOfferingTerms(input: {
  demoPaymentKeyHash?: string;
  demoStakeKeyHash?: string;
  demoSeed?: string;
  now?: number;
}): { terms: Terms; missingSeed: boolean; missingPaymentKey: boolean; missingStakeKey: boolean } {
  const now = input.now ?? Date.now();
  const roundedNow = Math.ceil(now / 1000) * 1000;
  const paymentKeyHash = input.demoPaymentKeyHash ?? "";
  const stakeKeyHash = input.demoStakeKeyHash ?? "";
  const seed = (input.demoSeed ?? "").trim();
  return {
    terms: {
      seed,
      administrator: paymentKeyHash,
      reserve: stakeKeyHash,
      treasury: DEMO_TREASURY_ADDRESS,
      startsAt: formatUtcIsoSeconds(roundedNow + DEMO_START_OFFSET_MS),
      endsAt: formatUtcIsoSeconds(roundedNow + DEMO_END_OFFSET_MS),
      tiers: "10, 1\n10, 2",
      minimum: "1",
      investorLimit: "10",
    },
    missingSeed: !seed,
    missingPaymentKey: !paymentKeyHash,
    missingStakeKey: !stakeKeyHash,
  };
}

export function parseAccreditedHolders(raw: string): string[] {
  const entries = raw.split(/[\s,]+/).map(entry => entry.trim()).filter(Boolean);
  const hashes: string[] = [];
  for (const entry of entries) {
    if (/^[0-9a-f]{56}$/i.test(entry)) {
      hashes.push(entry.toLowerCase());
      continue;
    }
    if (/^addr_test1[0-9a-z]+$/.test(entry)) {
      hashes.push(entry);
      continue;
    }
    throw new Error("Enter accredited buyers as 56-character stake key hashes or Preprod base addresses.");
  }
  const unique = [...new Set(hashes)];
  if (unique.length > MAX_ACCREDITED_HOLDERS) {
    throw new Error(`Enter at most ${MAX_ACCREDITED_HOLDERS} accredited stake key hashes.`);
  }
  return unique;
}

export function displayUsdcx(amount: string) {
  const value = BigInt(amount);
  return `${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, "0")}`;
}

export function buildOfferingParams(input: {
  instrument: OfferingPanelProps["instrument"];
  terms: Terms;
  action: Action;
  accredited?: string;
  quantity?: string;
  maxCost?: string;
  forQuote?: boolean;
}) {
  const { instrument, terms, action } = input;
  const paymentPolicyId = terms.paymentPolicyId?.trim().toLowerCase();
  if (paymentPolicyId && !/^[a-f0-9]{56}$/.test(paymentPolicyId)) {
    throw new Error("Enter a 56-character test payment policy ID.");
  }
  const seed = /^([a-f0-9]{64})#(\d+)$/i.exec(terms.seed.trim());
  if (!seed) throw new Error("Enter the offering output as transaction hash#index.");
  const administrator = terms.administrator.trim().toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(administrator)) throw new Error("Enter a 56-character administrator payment key hash.");
  const reserve = terms.reserve.trim().toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(reserve)) throw new Error("Enter a 56-character reserve stake key hash.");
  const treasury = terms.treasury.trim();
  if (!treasury.startsWith("addr_test1")) throw new Error("Enter a Preprod treasury payment address.");
  const startsAt = utcTimestamp(terms.startsAt);
  const endsAt = utcTimestamp(terms.endsAt);
  if (endsAt <= startsAt) throw new Error("Sale end time must be after the sale start time.");
  const lines = terms.tiers.trim().split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length < 1 || lines.length > 16) throw new Error("Enter between 1 and 16 price tiers.");
  const tiers = lines.map(line => {
    const [capacity, price, extra] = line.split(",").map(part => part.trim());
    if (!/^[1-9]\d*$/.test(capacity) || !price || extra !== undefined) throw new Error("Enter one tier per line as quantity, price.");
    const priceMicro = microUsdcx(price);
    if (BigInt(priceMicro) <= 0n) throw new Error("Each tier price must be positive.");
    return { capacity, price: priceMicro };
  });
  const minimum = microUsdcx(terms.minimum);
  if (BigInt(minimum) <= 0n) throw new Error("Minimum investment must be positive.");
  const investorLimit = microUsdcx(terms.investorLimit);

  const base = {
    ...instrument,
    ...(paymentPolicyId ? { paymentPolicyId } : {}),
    administrator,
    reserve,
    treasury,
    action,
    seed: { txHash: seed[1].toLowerCase(), outputIndex: Number(seed[2]) },
    startsAt,
    endsAt,
    tiers,
    minimum,
    investorLimit,
    ...(action === "accredit" ? { holders: parseAccreditedHolders(input.accredited ?? "") } : {}),
  };

  if (input.forQuote) {
    const trimmedQty = (input.quantity ?? "").trim();
    if (!/^[1-9]\d*$/.test(trimmedQty)) throw new Error("Enter a positive whole number of units to buy.");
    return { ...base, quantity: trimmedQty };
  }

  if (action === "buy") {
    const trimmedQty = (input.quantity ?? "").trim();
    if (!/^[1-9]\d*$/.test(trimmedQty)) throw new Error("Enter a positive whole number of units to buy.");
    const maxCostMicro = microUsdcx(input.maxCost ?? "");
    if (BigInt(maxCostMicro) <= 0n) throw new Error("Maximum payment must be positive.");
    return { ...base, quantity: trimmedQty, maxCost: maxCostMicro };
  }

  return base;
}

export default function OfferingPanel(props: OfferingPanelProps) {
  return <OfferingForm key={props.instrument.policyId} {...props} />;
}

function OfferingForm({
  instrument,
  enabled,
  canQuote,
  busy,
  demoEnabled = false,
  demoPaymentKeyHash,
  demoStakeKeyHash,
  demoSeed,
  run,
}: OfferingPanelProps) {
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const storageKey = `issuer-offering:${pathname}:${instrument.policyId}`;
  const [saved] = useState(() => {
    try {
      const descriptor = typeof sessionStorage !== "undefined" ? (sessionStorage.getItem(storageKey) ?? "") : "";
      return { descriptor, terms: readOfferingTerms(descriptor, instrument.policyId) };
    } catch {
      return { descriptor: "", terms: initialTerms };
    }
  });
  const [terms, setTerms] = useState(saved.terms);
  const [action, setAction] = useState<Action>(saved.descriptor ? "buy" : "attach");
  const [quantity, setQuantity] = useState("");
  const [maxCost, setMaxCost] = useState("");
  const [accredited, setAccredited] = useState("");
  const [descriptor, setDescriptor] = useState(saved.descriptor);
  const [error, setError] = useState<string>();
  const [quote, setQuote] = useState<{ key: string; result: Awaited<ReturnType<typeof fetchOfferingQuote>> }>();
  const [quoting, setQuoting] = useState(false);
  const quoteKey = JSON.stringify([instrument.policyId, terms, quantity]);
  const [termsLocked, setTermsLocked] = useState(Boolean(saved.descriptor));
  const [offerings, setOfferings] = useState<AvailableOffering[]>();
  const [catalogError, setCatalogError] = useState<string>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [selectedOffering, setSelectedOffering] = useState<string>();
  const canFillDemo = Boolean(demoEnabled) && !busy && !termsLocked && action === "attach";

  useEffect(() => {
    if (!canQuote || !/^[a-f0-9]{56}$/i.test(instrument.policyId.trim())) return;
    const controller = new AbortController();
    setCatalogError(undefined);
    void fetchOfferings(instrument.policyId, controller.signal)
      .then(result => { if (!controller.signal.aborted) setOfferings(result.offerings); })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError("Could not load offerings. Refresh or import the public terms below.");
      });
    return () => controller.abort();
  }, [canQuote, instrument.policyId, catalogRevision]);

  function saveTerms(current: Terms) {
    const value = JSON.stringify({ policyId: instrument.policyId, terms: current }, null, 2);
    setDescriptor(value);
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.setItem(storageKey, value);
    } catch { /* Storage can be disabled. */ }
  }

  function fillTestValues() {
    if (!canFillDemo) return;
    const demo = buildDemoOfferingTerms({ demoPaymentKeyHash, demoStakeKeyHash, demoSeed });
    const nextTerms: Terms = {
      ...demo.terms,
      paymentPolicyId: terms.paymentPolicyId,
      seed: demo.terms.seed || terms.seed,
      administrator: demo.terms.administrator || terms.administrator,
      reserve: demo.terms.reserve || terms.reserve,
    };
    setTerms(nextTerms);
    setQuote(undefined);
    if (!quantity.trim()) setQuantity("2");
    if (!maxCost.trim()) setMaxCost("2");
    const warnings: string[] = [];
    if (demo.missingSeed && !nextTerms.seed) {
      warnings.push("no spare ADA-only UTxO was found in the connected wallet for the offering seed");
    }
    if ((demo.missingPaymentKey && !nextTerms.administrator) || (demo.missingStakeKey && !nextTerms.reserve)) {
      warnings.push("the connected wallet address lacked a base-key payment or stake credential");
    }
    setError(
      warnings.length > 0
        ? `Filled demo terms, except ${warnings.join(" and ")}. Fill the remaining hash manually.`
        : undefined,
    );
  }

  function importTerms() {
    try {
      const imported = readOfferingTerms(descriptor, instrument.policyId);
      setTerms(imported);
      saveTerms(imported);
      setTermsLocked(true);
      setSelectedOffering(undefined);
      setAction("buy");
      setError(undefined);
    } catch {
      setError("Paste an offering description exported for this instrument policy ID.");
    }
  }

  function selectOffering(offering: AvailableOffering) {
    const { seed, startsAt, endsAt, tiers, minimum, investorLimit, ...identity } = offering.terms;
    const loaded = {
      ...identity,
      seed: `${seed.txHash}#${seed.outputIndex}`,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      tiers: tiers.map(tier => `${tier.capacity}, ${displayUsdcx(tier.price)}`).join("\n"),
      minimum: displayUsdcx(minimum),
      investorLimit: displayUsdcx(investorLimit),
    };
    setTerms(loaded);
    saveTerms(loaded);
    setTermsLocked(true);
    setSelectedOffering(offering.txHash);
    setAction(offering.status === "draft" && demoEnabled ? "fund" : "buy");
    setQuote(undefined);
    setMaxCost("");
    setError(undefined);
  }

  function newOffering() {
    setTerms(initialTerms);
    setTermsLocked(false);
    setSelectedOffering(undefined);
    setAction("attach");
    setQuote(undefined);
    setError(undefined);
  }

  async function quotePurchase() {
    setError(undefined);
    setQuote(undefined);
    let params: Record<string, unknown>;
    try {
      params = buildOfferingParams({ instrument, terms, action, quantity, forQuote: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not quote this purchase.");
      return;
    }
    setQuoting(true);
    try {
      const result = await fetchOfferingQuote(params);
      setQuote({ key: quoteKey, result });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not quote this purchase.");
    } finally {
      setQuoting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    try {
      const prepared = buildOfferingParams({ instrument, terms, action, accredited, quantity, maxCost });
      const submitted = await run("offering", prepared);
      if (submitted) {
        saveTerms(terms);
        setTermsLocked(true);
        if (action === "attach") setAction("fund");
        setCatalogRevision(value => value + 1);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the offering.");
    }
  }

  return (
    <>
      {canQuote && (
        <section className="issuer-known" aria-label="Available offerings">
          <strong>Available offerings</strong>
          <button type="button" className="copy" onClick={() => setCatalogRevision(value => value + 1)}>Refresh offerings</button>
          <div className="issuer-known-buttons">
            {offerings?.map(offering => {
              const now = Date.now();
              const status = offering.status === "pending" ? "Awaiting confirmation"
                : offering.status === "finalized" ? "Finalized"
                : now >= offering.terms.endsAt ? "Ended"
                : offering.status === "active" && now < offering.terms.startsAt ? "Upcoming · active at start"
                : offering.status === "active" ? "Active"
                : offering.status === "draft" && now < offering.terms.startsAt ? "Upcoming · draft"
                : offering.status;
              return <button type="button" className="copy" key={offering.txHash}
                aria-pressed={selectedOffering === offering.txHash}
                disabled={busy} onClick={() => selectOffering(offering)}>
                {status} · {new Date(offering.terms.startsAt).toLocaleString()} · {offering.txHash.slice(0, 8)}
              </button>;
            })}
          </div>
          {catalogError && <p role="status">{catalogError}</p>}
          {!catalogError && offerings?.length === 0 && <p>No offerings recorded for this instrument. Earlier offerings can be loaded from their public terms.</p>}
        </section>
      )}
      <form onSubmit={submit}>
        <label htmlFor="offering-action">Action</label>
        <select id="offering-action" value={action} onChange={e => setAction(e.target.value as Action)}>
          {Object.entries(actions).map(([id, label]) => <option key={id} value={id} disabled={id === "attach" && termsLocked}>{label}</option>)}
        </select>
        <div className="developer-actions">
          <button type="button" className="copy" disabled={!canFillDemo} onClick={fillTestValues}>
            Fill test values
          </button>
          {demoEnabled && termsLocked && <button type="button" className="copy" disabled={busy} onClick={newOffering}>Start a new offering</button>}
        </div>
        {termsLocked && <p>Loaded offering terms are fixed. Use Start a new offering to generate fresh values.</p>}
        {!demoEnabled && (
          <p className="issuer-setup-disclosure">
            Select an instrument you issued under <strong>Owned instruments</strong> to enable <strong>Fill test values</strong>.
          </p>
        )}
        {action === "attach" && <p>Use a confirmed spare wallet output. After attachment, apply the Settings proposal, mint the instrument if needed, fund the escrow, then activate.</p>}
        <p className="issuer-setup-disclosure">
          <strong>Payment asset:</strong> This offering settles in {terms.paymentPolicyId?.trim() ? "custom test" : "official Preprod"}{" "}
          <code>USDCx</code> ({USDCX_DECIMALS} decimals; 1 USDCx = 1,000,000 micro-units, policy{" "}
          <code>{terms.paymentPolicyId?.trim() || PREPROD_USDCX_POLICY_ID}</code>, asset hex <code>{PREPROD_USDCX_ASSET_NAME_HEX}</code>).
          Buyers pay USDCx directly to the treasury with a per-purchase receipt datum; ADA only covers transaction fees and min-ADA deposits.
        </p>
        <fieldset className="issuer-fieldset">
          <legend>Offering identity and terms</legend>
          <div className="issuer-form-grid">
            {termFields.map(({ key, label, placeholder }) => (
              <div key={key}>
                <label htmlFor={`offering-${key}`}>{label}</label>
                <input id={`offering-${key}`} value={terms[key] ?? ""} placeholder={placeholder} required={key !== "paymentPolicyId"} readOnly={termsLocked}
                  onChange={e => setTerms(previous => ({ ...previous, [key]: e.target.value }))} />
              </div>
            ))}
          </div>
          <label htmlFor="offering-tiers">Price tiers (units, USDCx per unit)</label>
          <textarea id="offering-tiers" value={terms.tiers} onChange={e => setTerms(p => ({ ...p, tiers: e.target.value }))} required readOnly={termsLocked} />
          <p className="issuer-setup-disclosure">
            <strong>Non-accredited vs. accredited buyers:</strong> Every buyer must first be approved under{" "}
            <strong>Holder eligibility</strong> in the instrument’s Settings. Non-accredited eligible buyers can still
            purchase between the minimum investment and the cumulative USDCx limit (set limit to <code>0</code> to require
            accreditation for all buyers). Adding a buyer’s stake key to the offering’s accredited list exempts them from
            the cumulative limit.
          </p>
        </fieldset>
        {action === "buy" && <>
          <label htmlFor="offering-quantity">Units to buy</label>
          <input id="offering-quantity" value={quantity} onChange={e => setQuantity(e.target.value)} pattern="[1-9][0-9]*" inputMode="numeric" required />
          <label htmlFor="offering-max">Maximum payment (USDCx)</label>
          <input id="offering-max" value={maxCost} onChange={e => setMaxCost(e.target.value)} inputMode="decimal" required />
          <button type="button" className="copy" disabled={!canQuote || quoting || busy} onClick={() => void quotePurchase()}>
            {quoting ? "Reading chain state…" : "Quote purchase"}
          </button>
          {quote?.key === quoteKey && <>
            <p role="status">{quote.result.status} offering. {quote.result.available} units in escrow.
              The quoted cost is {displayUsdcx(quote.result.cost)} USDCx before fees.</p>
            <button type="button" className="copy" disabled={busy} onClick={() => setMaxCost(displayUsdcx(quote.result.cost))}>
              Use quote as maximum payment
            </button>
          </>}
        </>}
        {action === "accredit" && <>
          <label htmlFor="offering-accredited">Accredited buyers (full list of stake key hashes or Preprod addresses)</label>
          <textarea id="offering-accredited" value={accredited} onChange={e => setAccredited(e.target.value)}
            placeholder="56-character stake key hashes or addr_test1… base addresses, separated by commas or new lines" />
          <p className="issuer-setup-disclosure">
            <strong>Update accreditation</strong> replaces the entire on-chain accredited list (up to 64 stake keys,
            signed by the offering administrator before finalization). Submit blank to clear all accredited buyers.
            Accredited buyers can exceed the cumulative USDCx limit, while CIP-113 Holder eligibility and the minimum
            investment still apply.
          </p>
        </>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={!enabled || busy}>{busy ? "Preparing…" : actions[action]}</button>
      </form>
      <details>
        <summary>Share or import offering terms</summary>
        <p>Copy these public terms after building the offering. A buyer can paste them and load the same offering under the instrument’s policy ID.</p>
        <label htmlFor="offering-description">Offering description</label>
        <textarea id="offering-description" value={descriptor} onChange={e => setDescriptor(e.target.value)} rows={5} />
        <button type="button" className="copy" onClick={importTerms}>Load terms</button>
      </details>
    </>
  );
}
