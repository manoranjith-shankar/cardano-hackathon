import { deserializeAddress, type UTxO } from "@meshsdk/core";
import { coversInstrumentHolding, PreprodInputError, type PreprodActionContext, type PreprodPrepared } from "./preprod-actions.js";
import { issuerHoldingAddress, issuerTransferAction, issuerTransferParts } from "./issuer.js";
import {
  attachUsdcxOfferingParts,
  buyUsdcxOfferingParts,
  finalizeUsdcxOfferingParts,
  manageUsdcxOfferingParts,
  prepareUsdcxOffering,
  quoteUsdcxPurchase,
  readUsdcxOffering,
  type SaleTerms,
  type UsdcxOffering,
} from "./usdcx-sto.js";

type Params = Record<string, unknown>;

function text(params: Params, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = params[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function integer(value: unknown, label: string, options: { positive?: boolean } = {}): bigint {
  let result: bigint;
  if (typeof value === "string") {
    if (!/^[0-9]+$/.test(value.trim())) throw new PreprodInputError(`Enter a valid ${label}.`);
    result = BigInt(value.trim());
  } else if (typeof value === "bigint") {
    result = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new PreprodInputError(`Enter a valid ${label}.`);
    result = BigInt(value);
  } else {
    throw new PreprodInputError(`Enter a valid ${label}.`);
  }
  if (options.positive && result <= 0n) throw new PreprodInputError(`Enter a positive ${label}.`);
  if (result < 0n) throw new PreprodInputError(`Enter a valid ${label}.`);
  return result;
}

function safeInteger(value: unknown, label: string): number {
  const number = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isSafeInteger(number) || number < 0) throw new PreprodInputError(`Enter a valid ${label}.`);
  return number;
}

function outputRef(value: unknown): UTxO["input"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const nested = row.input && typeof row.input === "object"
    ? row.input as Record<string, unknown>
    : undefined;
  const txHash = row.txHash ?? row.tx_hash ?? nested?.txHash;
  const outputIndex = row.outputIndex ?? row.output_index ?? nested?.outputIndex;
  if (typeof txHash !== "string" || !/^[0-9a-f]{64}$/i.test(txHash) ||
      (typeof outputIndex !== "number" && typeof outputIndex !== "string")) return undefined;
  const index = typeof outputIndex === "number" ? outputIndex : Number(outputIndex);
  if (!Number.isSafeInteger(index) || index < 0) return undefined;
  return { txHash: txHash.toLowerCase(), outputIndex: index };
}

function findInput(utxos: UTxO[], ref: UTxO["input"]): UTxO | undefined {
  return utxos.find(utxo => utxo.input.txHash === ref.txHash && utxo.input.outputIndex === ref.outputIndex);
}

function offeringInput<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof PreprodInputError) throw error;
    throw new PreprodInputError(error instanceof Error ? error.message : "Invalid offering parameters.");
  }
}

function stakeHash(address: unknown, label: string): string {
  if (typeof address !== "string") throw new PreprodInputError(`Enter a valid ${label}.`);
  try {
    const decoded = deserializeAddress(address);
    if (!address.startsWith("addr_test1") || !decoded.stakeCredentialHash) throw new PreprodInputError();
    return decoded.stakeCredentialHash;
  } catch {
    throw new PreprodInputError(`Use a Preprod base-key ${label}.`);
  }
}

function saleTerms(params: Params): SaleTerms {
  const paymentPolicyId = text(params, "paymentPolicyId")?.toLowerCase();
  if (paymentPolicyId && !/^[a-f0-9]{56}$/.test(paymentPolicyId)) {
    throw new PreprodInputError("Use a 56-character test payment policy ID.");
  }
  const seedValue = params.seed ?? params.offeringSeed;
  const seed = outputRef(seedValue);
  const administrator = text(params, "administrator", "adminPaymentKeyHash");
  const reserve = text(params, "reserve", "reserveStakeKeyHash");
  const treasury = text(params, "treasury", "treasuryAddress");
  const startsAt = safeInteger(params.startsAt ?? params.startTime, "offering start time");
  const endsAt = safeInteger(params.endsAt ?? params.endTime, "offering end time");
  if (!seed) throw new PreprodInputError("Supply the offering seed output.");
  if (!administrator || !/^[0-9a-f]{56}$/i.test(administrator)) throw new PreprodInputError("Supply a valid administrator payment key hash.");
  if (!reserve || !/^[0-9a-f]{56}$/i.test(reserve)) throw new PreprodInputError("Supply a valid reserve stake key hash.");
  if (!treasury) throw new PreprodInputError("Supply the issuer treasury address.");

  const rawTiers = params.tiers;
  if (!Array.isArray(rawTiers) || rawTiers.length < 1) throw new PreprodInputError("Supply at least one offering tier.");
  const tiers = rawTiers.map((row) => {
    if (!row || typeof row !== "object") throw new PreprodInputError("Invalid offering tier.");
    const tier = row as Record<string, unknown>;
    return {
      capacity: integer(tier.capacity, "tier capacity", { positive: true }),
      price: integer(tier.price ?? tier.priceMicroUsdcx, "tier price", { positive: true }),
    };
  });
  if (tiers.length > 16) throw new PreprodInputError("The offering supports at most 16 tiers.");

  return {
    seed,
    payment: paymentPolicyId ? { devnetPolicyId: paymentPolicyId } : "preprod",
    administrator: administrator.toLowerCase(),
    reserve: reserve.toLowerCase(),
    treasury,
    startsAt,
    endsAt,
    tiers,
    minimum: integer(params.minimum ?? params.minimumAmount ?? 1n, "minimum investment", { positive: true }),
    investorLimit: integer(params.investorLimit ?? params.cumulativeLimit ?? 0n, "investor limit"),
  };
}

async function liveState(p: Pick<PreprodActionContext, "provider">, sale: UsdcxOffering, params: Params) {
  const stateRows = await p.provider.fetchAddressUTxOs(sale.stateAddress, sale.stateUnit);
  const stateRef = outputRef(params.state ?? params.stateRef);
  const state = stateRef ? findInput(stateRows, stateRef) : stateRows.find(row =>
    row.output.amount.some(asset => asset.unit === sale.stateUnit && asset.quantity === "1"));
  if (!state) throw new PreprodInputError("No confirmed offering matches these terms. Wait for Create offering to confirm, or load the exact terms used to create it.");

  const inventoryUnit = sale.instrument.policyId + sale.instrument.assetName;
  const inventoryRows = await p.provider.fetchAddressUTxOs(sale.escrowAddress, inventoryUnit);
  const inventoryRef = outputRef(params.inventory ?? params.inventoryRef);
  const current = offeringInput(() => readUsdcxOffering(sale, state));
  const remaining = sale.capacity - current.sold;
  const usable = inventoryRows.filter(row => coversInstrumentHolding(row, inventoryUnit, 1n));
  const inventory = inventoryRef ? findInput(usable, inventoryRef) : usable.find(row =>
    row.output.amount.some(asset => asset.unit === inventoryUnit && BigInt(asset.quantity) === remaining));
  return { state, inventory, current };
}

export function publicOfferingTerms(params: Params) {
  const { seed, payment, tiers, minimum, investorLimit, ...terms } = saleTerms(params);
  return { ...terms, seed, ...(typeof payment === "object" ? { paymentPolicyId: payment.devnetPolicyId } : {}),
    tiers: tiers.map(tier => ({ capacity: tier.capacity.toString(), price: tier.price.toString() })),
    minimum: minimum.toString(), investorLimit: investorLimit.toString() };
}

export async function offeringStatus(p: Pick<PreprodActionContext, "provider" | "deployment">, policy: Parameters<typeof prepareUsdcxOffering>[1], params: Params) {
  const sale = prepareUsdcxOffering(p.deployment, policy, saleTerms(params));
  const outputs = await p.provider.fetchAddressUTxOs(sale.stateAddress, sale.stateUnit);
  const output = outputs.find(row => row.output.amount.some(asset => asset.unit === sale.stateUnit && asset.quantity === "1"));
  return output ? readUsdcxOffering(sale, output).status : undefined;
}

export async function readOfferingQuote(p: Pick<PreprodActionContext, "provider" | "deployment" | "resolveInstrument">, params: Params) {
  const { instrument } = await p.resolveInstrument(params);
  const sale = offeringInput(() => prepareUsdcxOffering(p.deployment, instrument.policy, saleTerms(params)));
  const { current, inventory } = await liveState(p, sale, params);
  const quantity = integer(params.quantity, "purchase quantity", { positive: true });
  const unit = instrument.policy.policyId + instrument.policy.assetName;
  try {
    return {
      status: current.status,
      sold: current.sold.toString(),
      available: inventory?.output.amount.find(asset => asset.unit === unit)?.quantity ?? "0",
      cost: quoteUsdcxPurchase(sale, current.sold, quantity).toString(),
    };
  } catch {
    throw new PreprodInputError("The quantity exceeds the remaining tier capacity.");
  }
}

export async function buildOffering(
  p: PreprodActionContext,
  params: Params,
): Promise<PreprodPrepared> {
  if (p.deployment.config.networkId !== 0) throw new PreprodInputError("Use a Cardano Preprod deployment.");
  const resolved = await p.resolveInstrument(params);
  const policyId = resolved.instrument.policy.policyId;
  const assetName = resolved.instrument.policy.assetName;
  const sale = offeringInput(() => prepareUsdcxOffering(p.deployment, resolved.instrument.policy, saleTerms(params)));
  const action = text(params, "action", "mode")?.toLowerCase() ?? "buy";

  if (action === "attach" || action === "create") {
    const seedRef = outputRef(params.seed ?? params.offeringSeed);
    if (!seedRef) throw new PreprodInputError("Supply the offering attachment seed.");
    const seed = findInput(p.wallet.utxos, seedRef);
    if (!seed) throw new PreprodInputError("The offering attachment seed is not available in the connected wallet.");
    if (sale.terms.administrator !== p.wallet.payment) throw new PreprodInputError("Connect the offering administrator to attach it.");
    const holders = new Map(resolved.config.eligibleHolders.map(credential => [`${credential.kind}:${credential.hash}`, credential]));
    holders.set(`script:${sale.escrow.hash}`, sale.escrow);
    holders.set(`key:${sale.terms.reserve}`, { kind: "key", hash: sale.terms.reserve });
    const window = await p.window();
    const stateLovelace = params.stateLovelace === undefined ? undefined : integer(params.stateLovelace, "state ADA deposit");
    const parts = offeringInput(() => attachUsdcxOfferingParts(sale, seed, resolved.node, {
      lovelace: stateLovelace,
      registerStake: params.registerStake === false ? false : undefined,
    }));
    return p.build([...p.proposeSettings(resolved, { ...resolved.config, eligibleHolders: [...holders.values()] }, window), ...parts],
      `Attach the USDCx offering and propose escrow eligibility (${sale.stateUnit})`, { exclude: [seed.input], validUntil: window.until });
  }

  const { state, inventory, current } = await liveState(p, sale, params);
  const window = await p.window();
  if (action !== "buy" && action !== "purchase" && action !== "fund" && sale.terms.administrator !== p.wallet.payment) {
    throw new PreprodInputError("Connect the offering administrator for this action.");
  }
  if (action === "fund") {
    if (current.status !== "draft" || inventory) throw new PreprodInputError("Fund an empty draft offering once, with the full tier capacity.");
    const owner = stakeHash(p.wallet.address, "holder address");
    const unit = policyId + assetName;
    const holdings = await p.provider.fetchAddressUTxOs(issuerHoldingAddress(p.deployment, owner), unit);
    const holding = holdings.find(utxo => coversInstrumentHolding(utxo, unit, sale.capacity));
    if (!holding) throw new PreprodInputError("Mint or acquire the full tier capacity in one holding before funding the offering.");
    if (resolved.terms.enforceEligibility && !resolved.config.eligibleHolders.some(credential =>
      credential.kind === "script" && credential.hash === sale.escrow.hash)) {
      throw new PreprodInputError("Apply the offering’s pending escrow eligibility proposal before funding.");
    }
    const parts = offeringInput(() => issuerTransferParts({
      deployment: p.deployment, policy: resolved.instrument.policy, node: resolved.node, holding,
      recipient: sale.escrow, quantity: sale.capacity, transferAction: issuerTransferAction(resolved.settings, resolved.node),
      validFrom: window.from, expiresAt: window.until,
    }));
    return p.build(parts, `Fund offering escrow with ${sale.capacity} units`, { validUntil: window.until });
  }

  if (action === "activate") {
    if (!inventory) throw new PreprodInputError("Fund the full tier inventory before activating.");
    const parts = offeringInput(() => manageUsdcxOfferingParts(sale, state, { type: "activate", inventory }));
    return p.build(parts, `Activate the tiered USDCx offering for ${assetName}`);
  }
  if (action === "pause") {
    const parts = offeringInput(() => manageUsdcxOfferingParts(sale, state, { type: "pause" }));
    return p.build(parts, `Pause the tiered USDCx offering for ${assetName}`);
  }
  if (action === "resume") {
    const parts = offeringInput(() => manageUsdcxOfferingParts(sale, state, { type: "resume" }));
    return p.build(parts, `Resume the tiered USDCx offering for ${assetName}`);
  }
  if (action === "accredit") {
    const holders = params.holders ?? params.accreditedHolders;
    if (!Array.isArray(holders) || holders.some(holder => typeof holder !== "string")) {
      throw new PreprodInputError("Supply accredited holder stake key hashes.");
    }
    const accreditedHolders = [...new Set((holders as string[]).map(holder =>
      /^[a-f0-9]{56}$/i.test(holder) ? holder.toLowerCase() : stakeHash(holder, "accredited buyer")))];
    const parts = offeringInput(() => manageUsdcxOfferingParts(sale, state, { type: "accredit", holders: accreditedHolders }));
    return p.build(parts, `Update accreditation for the tiered USDCx offering`);
  }
  if (action === "finalize") {
    const stateLovelace = params.stateLovelace === undefined ? undefined : integer(params.stateLovelace, "state ADA deposit");
    const parts = offeringInput(() => finalizeUsdcxOfferingParts({
      sale, state, registry: resolved.node, settings: resolved.settings, inventory,
      validFrom: window.from, expiresAt: window.until,
      stateLovelace,
    }));
    return p.build(parts, `Finalize the tiered USDCx offering for ${assetName}`);
  }
  if (action !== "buy" && action !== "purchase") throw new PreprodInputError("Choose a supported offering action.");

  if (current.status !== "active") throw new PreprodInputError("Activate the offering before buying units.");
  if (!inventory) throw new PreprodInputError("No purchase inventory remains.");
  const buyer = stakeHash(p.wallet.address, "connected buyer address");
  if (!resolved.config.eligibleHolders.some(credential => credential.kind === "key" && credential.hash === buyer)) {
    throw new PreprodInputError("Approve the connected buyer address in Holder eligibility before buying units.");
  }
  const quantity = integer(params.quantity ?? params.amount, "purchase quantity", { positive: true });
  const maxCost = integer(params.maxCost ?? params.maximumCost, "maximum USDCx cost", { positive: true });
  if (window.from < sale.terms.startsAt) throw new PreprodInputError("The offering sale window has not started yet.");
  const expiresAt = Math.min(window.until, sale.terms.endsAt);
  if (window.from >= expiresAt) throw new PreprodInputError("The purchase window has closed.");
  const cost = offeringInput(() => quoteUsdcxPurchase(sale, current.sold, quantity));
  if (cost > maxCost) {
    throw new PreprodInputError(`The current quote (${cost} micro-USDCx) exceeds your maximum payment (${maxCost}).`);
  }
  const usdcxBalance = p.wallet.utxos.reduce((sum, utxo) => {
    const asset = utxo.output.amount.find(entry => entry.unit === sale.paymentUnit);
    return sum + (asset ? BigInt(asset.quantity) : 0n);
  }, 0n);
  if (usdcxBalance < cost) {
    throw new PreprodInputError("The connected wallet does not hold enough Preprod USDCx for this purchase.");
  }
  const stateLovelace = params.stateLovelace === undefined ? undefined : integer(params.stateLovelace, "state ADA deposit");
  const parts = offeringInput(() => buyUsdcxOfferingParts({
    sale, state, registry: resolved.node, settings: resolved.settings,
    inventory, buyer, quantity, maxCost,
    validFrom: window.from, expiresAt,
    stateLovelace,
  }));
  return p.build(parts, `Purchase ${quantity} units for ${cost} millionths of USDCx`, { validUntil: expiresAt });
}
