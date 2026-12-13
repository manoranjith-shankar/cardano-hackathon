import {
  DEFAULT_PROTOCOL_PARAMETERS, deserializeAddress, deserializeDatum, mConStr0, mConStr1, mConStr2, mConStr3,
  minCoin, mint, output, pubKeyAddress, referenceInput, serializeAddressObj, spend, validity,
  type Data, type PartEntry, type PlutusScript, type RedeemerContext, type UTxO,
} from "@meshsdk/core";
import {
  addressToData, authorizationParts, credentialToData, outputRefToData, registerWithdrawalScript,
  scriptAddressOf, scriptHashOf, applyScript, type CoreDeployment, type Credential,
} from "@contracts-library/meshjs";
import { bundledBlueprint, findValidator, type Blueprint } from "./blueprint.js";
import { issuerHoldingAddress, issuerTransferAction, issuerTransferParts, verifyIssuerRegistration, type IssuerPolicy } from "./issuer.js";

export const USDCX_ASSET_NAME = "5553444378";
export const USDCX_DECIMALS = 6;
export const USDCX_POLICIES = {
  mainnet: "1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e34",
  preprod: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
} as const;

const stateName = "75736463782d73746f";
const maxInvestors = 64;
const constructors = [mConStr0, mConStr1, mConStr2, mConStr3];

export type SaleTier = { capacity: bigint; price: bigint };
export type SaleTerms = {
  seed: UTxO["input"];
  payment: "mainnet" | "preprod" | { devnetPolicyId: string };
  administrator: string;
  reserve: string;
  treasury: string;
  startsAt: number;
  endsAt: number;
  tiers: readonly SaleTier[];
  minimum: bigint;
  investorLimit: bigint;
};

export type UsdcxOffering = {
  module: "usd-tiered-usdcx/1";
  deployment: CoreDeployment;
  instrument: IssuerPolicy;
  terms: SaleTerms;
  script: PlutusScript;
  stateUnit: string;
  paymentUnit: string;
  stateAddress: string;
  escrow: Credential;
  escrowAddress: string;
  capacity: bigint;
};

const isHash = (value: string) => /^[0-9a-f]{56}$/.test(value);

export function prepareUsdcxOffering(deployment: CoreDeployment, instrument: IssuerPolicy, terms: SaleTerms, blueprint: Blueprint | null = bundledBlueprint): UsdcxOffering {
  if (!blueprint) throw new Error("Build the offering blueprint first.");
  const networkId = deployment.config.networkId;
  const paymentPolicy = typeof terms.payment === "string" ? USDCX_POLICIES[terms.payment] : terms.payment.devnetPolicyId;
  if ((terms.payment === "mainnet" ? 1 : 0) !== networkId || !isHash(paymentPolicy) || paymentPolicy === instrument.policyId) {
    throw new Error("Choose the USDCx policy for this network.");
  }
  const { pubKeyHash, stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(terms.treasury);
  if (!pubKeyHash || serializeAddressObj(pubKeyAddress(
    pubKeyHash, stakeCredentialHash || stakeScriptCredentialHash || undefined, Boolean(stakeScriptCredentialHash),
  ), networkId) !== terms.treasury || !isHash(terms.administrator) || !isHash(terms.reserve)) {
    throw new Error("Supply a treasury payment address and valid administrator and reserve credentials.");
  }
  if (!Number.isSafeInteger(terms.startsAt) || !Number.isSafeInteger(terms.endsAt) || terms.startsAt < 0 || terms.endsAt <= terms.startsAt ||
      terms.tiers.length < 1 || terms.tiers.length > 16 || terms.tiers.some(tier => tier.capacity <= 0n || tier.price <= 0n) ||
      terms.minimum <= 0n || terms.investorLimit < 0n) {
    throw new Error("Invalid offering window, tiers, or investment limits.");
  }
  const script = applyScript(findValidator(blueprint, "usdcx_sto.mint"), [
    outputRefToData(terms.seed),
    mConStr0([
      instrument.policyId, instrument.assetName, paymentPolicy, USDCX_ASSET_NAME,
      credentialToData(deployment.core.programmableLogicBaseCred), deployment.core.registryNodeCs, instrument.settingsPolicy,
      terms.administrator, terms.reserve, addressToData(terms.treasury), terms.startsAt, terms.endsAt,
      terms.tiers.map(tier => mConStr0([tier.capacity, tier.price])), terms.minimum, terms.investorLimit,
    ]),
  ]);
  const hash = scriptHashOf(script);
  const escrow: Credential = { kind: "script", hash };
  return {
    module: "usd-tiered-usdcx/1", deployment, instrument, terms, script,
    stateUnit: hash + stateName, paymentUnit: paymentPolicy + USDCX_ASSET_NAME,
    stateAddress: scriptAddressOf(hash, networkId), escrow, escrowAddress: issuerHoldingAddress(deployment, escrow),
    capacity: terms.tiers.reduce((sum, tier) => sum + tier.capacity, 0n),
  };
}

const statuses = ["draft", "active", "paused", "finalized"] as const;
export type OfferingState = {
  status: typeof statuses[number]; sold: bigint; raised: bigint; accredited: string[];
  investors: { holder: string; paid: bigint }[];
};

function stateData(state: OfferingState): Data {
  return mConStr0([
    constructors[statuses.indexOf(state.status)]([]), state.sold, state.raised, state.accredited,
    state.investors.map(investor => mConStr0([investor.holder, investor.paid])),
  ]);
}

export function readUsdcxOffering(sale: UsdcxOffering, state: UTxO): OfferingState {
  if (state.output.address !== sale.stateAddress || !state.output.plutusData ||
      !state.output.amount.some(asset => asset.unit === sale.stateUnit && asset.quantity === "1")) {
    throw new Error("Expected the authenticated offering state.");
  }
  type Bytes = { bytes: string };
  type Int = { int: bigint };
  type Investor = { constructor: bigint; fields: [Bytes, Int] };
  const data = deserializeDatum<{
    constructor: bigint;
    fields: [{ constructor: bigint; fields: [] }, Int, Int, { list: Bytes[] }, { list: Investor[] }];
  }>(state.output.plutusData);
  if (data.constructor !== 0n || data.fields.length !== 5) throw new Error("Invalid offering datum.");
  const [statusData, sold, raised, accredited, investors] = data.fields;
  const status = statuses[Number(statusData.constructor)];
  if (!status || statusData.fields.length) throw new Error("Invalid offering status.");
  return { status, sold: sold.int, raised: raised.int, accredited: accredited.list.map(key => key.bytes),
    investors: investors.list.map(({ fields: [key, paid] }) => ({ holder: key.bytes, paid: paid.int })) };
}

/** Combine with the instrument's Settings launch or proposal in the same transaction. */
export function attachUsdcxOfferingParts(sale: UsdcxOffering, seed: UTxO, registry: UTxO, options: { lovelace?: bigint; registerStake?: boolean } = {}): PartEntry[] {
  verifyIssuerRegistration(sale.deployment, sale.instrument, registry);
  if (seed.input.txHash !== sale.terms.seed.txHash || seed.input.outputIndex !== sale.terms.seed.outputIndex) {
    throw new Error("Use the seed reserved for this offering.");
  }
  return [
    ...authorizationParts({ kind: "key", hash: sale.terms.administrator }, undefined),
    spend.pubKey({ utxo: seed }),
    mint.plutus({ script: sale.script, assets: { [stateName]: 1n }, redeemer: {
      data: tx => mConStr0([tx.output("stoState"), tx.referenceInput(registry)]),
    } }),
    output({ label: "stoState", address: sale.stateAddress,
      value: { [sale.stateUnit]: 1n, ...(options.lovelace !== undefined ? { lovelace: options.lovelace } : {}) },
      datum: { type: "inline", data: stateData({ status: "draft", sold: 0n, raised: 0n, accredited: [], investors: [] }) } }),
    ...(options.registerStake === false ? [] : [registerWithdrawalScript(sale.script)]),
    referenceInput({ utxo: registry }),
  ];
}

function transition(sale: UsdcxOffering, state: UTxO, next: OfferingState, action: (index: number, tx: RedeemerContext) => Data, lovelace?: bigint): PartEntry[] {
  const deposit = BigInt(state.output.amount.find(asset => asset.unit === "lovelace")!.quantity);
  if (lovelace !== undefined && lovelace < deposit) throw new Error("Keep the current offering state ADA deposit.");
  const datum = { type: "inline" as const, data: stateData(next) };
  const minimum = lovelace ?? minCoin(
    output({ label: "stoState", address: sale.stateAddress, value: { [sale.stateUnit]: 1n }, datum }),
    DEFAULT_PROTOCOL_PARAMETERS,
  );
  return [
    spend.plutus({ utxo: state, script: sale.script, redeemer: { data: tx => action(tx.output("stoState"), tx) } }),
    output({ label: "stoState", address: sale.stateAddress,
      value: { [sale.stateUnit]: 1n, lovelace: minimum > deposit ? minimum : deposit },
      datum }),
  ];
}

export function manageUsdcxOfferingParts(sale: UsdcxOffering, state: UTxO, action:
  { type: "activate"; inventory: UTxO } | { type: "pause" } | { type: "resume" } | { type: "accredit"; holders: string[] },
  lovelace?: bigint): PartEntry[] {
  const current = readUsdcxOffering(sale, state);
  const admin = authorizationParts({ kind: "key", hash: sale.terms.administrator }, undefined);
  switch (action.type) {
    case "activate": {
      if (current.status !== "draft" || inventoryAmount(sale, action.inventory) !== sale.capacity) throw new Error("Activation requires a draft and the full tier inventory.");
      return [...admin, ...transition(sale, state, { ...current, status: "active" }, index => mConStr0([index]), lovelace), referenceInput({ utxo: action.inventory })];
    }
    case "pause":
      if (current.status !== "active") throw new Error("Only an active offering can be paused.");
      return [...admin, ...transition(sale, state, { ...current, status: "paused" }, index => mConStr1([index]), lovelace)];
    case "resume":
      if (current.status !== "paused") throw new Error("Only a paused offering can be resumed.");
      return [...admin, ...transition(sale, state, { ...current, status: "active" }, index => mConStr2([index]), lovelace)];
    case "accredit": {
      if (current.status === "finalized" || action.holders.length > maxInvestors || !action.holders.every(isHash)) throw new Error("Invalid accredited-holder update.");
      const accredited = [...new Set(action.holders)];
      return [...admin, ...transition(sale, state, { ...current, accredited }, index => mConStr3([index, accredited]), lovelace)];
    }
  }
}

export function quoteUsdcxPurchase(sale: UsdcxOffering, sold: bigint, quantity: bigint): bigint {
  if (sold < 0n || quantity <= 0n || sold + quantity > sale.capacity) throw new Error("The requested quantity exceeds the offering inventory.");
  let cost = 0n;
  let start = 0n;
  for (const tier of sale.terms.tiers) {
    const end = start + tier.capacity;
    const from = sold > start ? sold : start;
    const to = sold + quantity < end ? sold + quantity : end;
    if (to > from) cost += (to - from) * tier.price;
    start = end;
  }
  return cost;
}

function inventoryAmount(sale: UsdcxOffering, inventory: UTxO): bigint {
  if (inventory.output.address !== sale.escrowAddress) throw new Error("Use the offering's CIP-113 inventory.");
  const quantity = inventory.output.amount.find(asset => asset.unit === sale.instrument.policyId + sale.instrument.assetName)?.quantity;
  if (!quantity) throw new Error("The offering inventory has no instrument tokens.");
  return BigInt(quantity);
}

type SaleSpend = { sale: UsdcxOffering; state: UTxO; registry: UTxO; settings: UTxO; validFrom: number; expiresAt: number; stateLovelace?: bigint };

function releaseInventory(p: SaleSpend, inventory: UTxO, recipient: string, quantity?: bigint): PartEntry[] {
  return issuerTransferParts({
    deployment: p.sale.deployment, policy: p.sale.instrument, node: p.registry, holding: inventory,
    recipient, quantity, transferAction: issuerTransferAction(p.settings, p.registry),
    ownerAuthorizer: { scriptCbor: p.sale.script.code }, validFrom: p.validFrom, expiresAt: p.expiresAt,
  });
}

export function buyUsdcxOfferingParts(p: SaleSpend & { inventory: UTxO; buyer: string; quantity: bigint; maxCost: bigint }): PartEntry[] {
  const { sale, buyer, quantity, maxCost } = p;
  const state = readUsdcxOffering(sale, p.state);
  if (state.status !== "active" || p.validFrom < sale.terms.startsAt || p.expiresAt > sale.terms.endsAt) {
    throw new Error("The purchase requires an active offering and a validity window inside the sale window.");
  }
  if (inventoryAmount(sale, p.inventory) !== sale.capacity - state.sold) throw new Error("Refresh the offering inventory.");
  const due = quoteUsdcxPurchase(sale, state.sold, quantity);
  const paid = (state.investors.find(investor => investor.holder === buyer)?.paid ?? 0n) + due;
  if (due > maxCost || paid < sale.terms.minimum) throw new Error("The quote is outside the purchase limits.");
  if (!state.accredited.includes(buyer) && paid > sale.terms.investorLimit) throw new Error("The purchase exceeds the investor limit.");
  const others = state.investors.filter(investor => investor.holder !== buyer);
  if (others.length >= maxInvestors) throw new Error("The offering has reached its investor capacity.");
  const next = { ...state, sold: state.sold + quantity, raised: state.raised + due, investors: [{ holder: buyer, paid }, ...others] };
  return [
    ...releaseInventory(p, p.inventory, buyer, quantity),
    ...authorizationParts({ kind: "key", hash: buyer }, undefined),
    ...transition(sale, p.state, next, (index, tx) => ({ alternative: 4, fields: [index, buyer, quantity, maxCost, tx.referenceInput(p.settings)] }), p.stateLovelace),
    output({ label: "stoTreasury", address: sale.terms.treasury, value: { [sale.paymentUnit]: due },
      datum: { type: "inline", data: mConStr0([outputRefToData(p.state.input)]) } }),
  ];
}

export function finalizeUsdcxOfferingParts(p: SaleSpend & { inventory?: UTxO }): PartEntry[] {
  const { sale } = p;
  const state = readUsdcxOffering(sale, p.state);
  const remaining = sale.capacity - state.sold;
  const sweep = state.status === "finalized";
  if (sweep && !p.inventory) throw new Error("Select inventory to recover.");
  if (!sweep && remaining > 0n && p.validFrom < sale.terms.endsAt) throw new Error("Wait for the offering to end before finalizing unsold inventory.");
  const balance = p.inventory ? inventoryAmount(sale, p.inventory) : 0n;
  if (!sweep && state.status !== "draft" && balance !== remaining) throw new Error("Return the remaining inventory at finalization.");
  return [
    ...authorizationParts({ kind: "key", hash: sale.terms.administrator }, undefined),
    ...transition(sale, p.state, { ...state, status: "finalized" }, index => ({ alternative: sweep ? 6 : 5, fields: [index] }), p.stateLovelace),
    ...(p.inventory ? releaseInventory(p, p.inventory, sale.terms.reserve)
      : [validity({ from: p.validFrom, until: p.expiresAt })]),
  ];
}
