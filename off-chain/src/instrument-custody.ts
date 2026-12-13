import { deserializeAddress, mConStr0, mint, output, referenceInput, spend, withdrawal, type PartEntry, type UTxO } from "@meshsdk/core";
import {
  addressToData, authorizationParts, credentialToData, issuanceLogicRedeemer, issuanceMintRedeemer, outputRefToData,
  registerWithdrawalScript, scriptAddressOf, scriptHashOf, type Credential,
} from "@contracts-library/meshjs";
import { bundledBlueprint } from "./blueprint.js";
import { issuerHoldingAddress, issuerTransferAction, issuerTransferSpendParts, verifyIssuerRegistration } from "./issuer.js";
import {
  amountOf, assertModuleOutput, bindingData, boolData, checkKey, checkSeed, checkWindow, ctor, datumFields, initModuleParts, keyParts,
  readBool, serviceModule, servicePayout, updateModuleParts,
  type Bool, type InstrumentBinding, type Int, type ModuleOutput, type ValidityWindow,
} from "./servicing.js";

const vestingMarker = "76657374696e67";
const redemptionMarker = "726564656d7074696f6e";
type CustodySpend = InstrumentBinding & { registry: UTxO; settings: UTxO; holding: UTxO; window: ValidityWindow; state: UTxO; lovelace?: bigint };

function transferContext(p: CustodySpend) {
  return { deployment: p.deployment, policy: p.instrument, node: p.registry, holding: p.holding,
    transferAction: issuerTransferAction(p.settings, p.registry), validFrom: p.window.from, expiresAt: p.window.until };
}

function instrumentAmount(p: InstrumentBinding, holding: UTxO) {
  const token = p.instrument.policyId + p.instrument.assetName;
  const otherAssets = holding.output.amount.filter(asset => asset.unit !== "lovelace");
  if (otherAssets.length !== 1 || otherAssets[0].unit !== token || holding.output.plutusData || holding.output.dataHash || holding.output.scriptRef) {
    throw new Error("Select a datum-free holding containing just the instrument.");
  }
  return { token, units: BigInt(otherAssets[0].quantity) };
}

export type VestingTerms = {
  seed: UTxO["input"];
  administrator: string;
  beneficiary: string;
  reserve: string;
  amount: bigint;
  startsAt: number;
  cliff: number;
  endsAt: number;
  revocable: boolean;
};

export type InstrumentVesting = ModuleOutput & InstrumentBinding & { terms: VestingTerms; escrow: Credential; escrowAddress: string };
const vestingData = (released: bigint, closed: boolean) => mConStr0([released, boolData(closed)]);

export function prepareInstrumentVesting(binding: InstrumentBinding, terms: VestingTerms, blueprint = bundledBlueprint): InstrumentVesting {
  [terms.administrator, terms.beneficiary, terms.reserve].forEach(checkKey);
  if (![terms.startsAt, terms.cliff, terms.endsAt].every(Number.isSafeInteger) || terms.startsAt < 0 || terms.endsAt <= terms.startsAt ||
      terms.cliff < terms.startsAt || terms.cliff > terms.endsAt || terms.amount <= 0n || terms.beneficiary === terms.reserve) {
    throw new Error("Invalid vesting quantity, beneficiary, reserve or dates.");
  }
  const data = mConStr0([bindingData(binding), credentialToData(binding.deployment.core.programmableLogicBaseCred),
    terms.administrator, terms.beneficiary, terms.reserve, terms.amount, terms.startsAt, terms.cliff, terms.endsAt, boolData(terms.revocable)]);
  const module = serviceModule(binding.deployment.config.networkId, blueprint, "instrument_vesting.mint", [outputRefToData(terms.seed), data], vestingMarker);
  const escrow = { kind: "script", hash: module.hash } as const;
  return { ...module, ...binding, terms, escrow, escrowAddress: issuerHoldingAddress(binding.deployment, escrow) };
}

/** Include the instrument's authorized Settings update in this attachment transaction. */
export function attachInstrumentVestingParts(vesting: InstrumentVesting, seed: UTxO, registry: UTxO, options: { lovelace?: bigint; registerStake?: boolean } = {}): PartEntry[] {
  checkSeed(vesting.terms.seed, seed);
  verifyIssuerRegistration(vesting.deployment, vesting.instrument, registry);
  return [...keyParts(vesting.terms.administrator), ...initModuleParts({ module: vesting, seed, lovelace: options.lovelace, datum: vestingData(0n, false),
    redeemer: tx => mConStr0([tx.output("serviceState"), tx.referenceInput(registry)]) }),
    ...(options.registerStake === false ? [] : [registerWithdrawalScript(vesting.script)]), referenceInput({ utxo: registry })];
}

export function readInstrumentVesting(state: UTxO) {
  const [released, closed] = datumFields<[Int, Bool]>(state, 2);
  return { released: released.int, closed: readBool(closed) };
}

export function vestedInstrumentQuantity(terms: VestingTerms, time: number): bigint {
  return time < terms.cliff ? 0n : terms.amount * BigInt(Math.min(time, terms.endsAt) - terms.startsAt) / BigInt(terms.endsAt - terms.startsAt);
}

export function instrumentVestingParts(p: Omit<CustodySpend, keyof InstrumentBinding> & {
  vesting: InstrumentVesting;
  action: { type: "release"; quantity: bigint } | { type: "revoke" };
}): PartEntry[] {
  const { vesting, action, state, window, holding } = p;
  checkWindow(window);
  const { terms, deployment } = vesting;
  const current = readInstrumentVesting(state);
  const { token, units } = instrumentAmount(vesting, holding);
  const vested = vestedInstrumentQuantity(terms, action.type === "revoke" ? window.until : window.from);
  const available = vested - current.released;
  if (current.closed || available < 0n || holding.output.address !== vesting.escrowAddress || units !== terms.amount - current.released) {
    throw new Error("Use the active grant's full remaining inventory.");
  }
  const release = action.type === "release";
  const paid = action.type === "release" ? action.quantity : available;
  if ((release && (paid <= 0n || paid > available)) || (!release && !terms.revocable)) throw new Error("The requested release or revocation is unavailable.");
  const leftovers = units - paid;
  const out = (address: string, quantity: bigint) => quantity > 0n ? [output({ address, value: { [token]: quantity } })] : [];
  return [...issuerTransferSpendParts({ ...transferContext({ ...vesting, ...p }), ownerAuthorizer: { scriptCbor: vesting.script.code } }),
    ...keyParts(release ? terms.beneficiary : terms.administrator),
    ...updateModuleParts({ module: vesting, state, lovelace: p.lovelace, datum: vestingData(current.released + paid, !release || leftovers === 0n),
      redeemer: tx => release ? mConStr0([tx.output("serviceState"), paid]) : ctor(1, [tx.output("serviceState")]) }),
    ...out(issuerHoldingAddress(deployment, terms.beneficiary), paid),
    ...out(release ? vesting.escrowAddress : issuerHoldingAddress(deployment, terms.reserve), leftovers)];
}

export type Redemption = ModuleOutput & InstrumentBinding & { terms: NonNullable<InstrumentBinding["instrument"]["redemption"]> };

export function instrumentRedemption(binding: InstrumentBinding): Redemption {
  const { instrument, deployment } = binding;
  if (!instrument.redemption) throw new Error("This instrument policy has no redemption profile.");
  const script = instrument.issuance;
  const hash = scriptHashOf(script);
  return { ...binding, terms: instrument.redemption, script, hash, name: redemptionMarker, unit: hash + redemptionMarker,
    address: scriptAddressOf(hash, deployment.config.networkId) };
}

function repaymentReserve(redemption: Redemption, retired: bigint): Record<string, bigint> {
  const { repayment, supply } = redemption.terms;
  return repayment && supply > retired ? { [repayment.paymentUnit]: (supply - retired) * repayment.unitPrincipal } : {};
}

export function fundInstrumentRedemptionParts(redemption: Redemption, seed: UTxO, issuer: Credential, lovelace?: bigint): PartEntry[] {
  checkSeed(redemption.terms.seed, seed);
  return [...authorizationParts(issuer, undefined), ...initModuleParts({ module: redemption, seed, lovelace,
    assets: repaymentReserve(redemption, 0n), datum: mConStr0([0n]), redeemer: tx => mConStr0([tx.output("serviceState")]) })];
}

/** Publish once per instrument. The ledger calculates the ADA required by the reference script. */
export function publishRedemptionReferenceParts(redemption: Redemption): PartEntry[] {
  return [output({ label: "redemptionReference", address: redemption.address, value: {}, scriptRef: redemption.script })];
}

export function readInstrumentRedemption(state: UTxO): bigint {
  return datumFields<[Int]>(state, 1)[0].int;
}

/** Surrender the unused issuance seed atomically to cancel and recover a prefunded reserve. */
export function cancelInstrumentRedemptionParts(redemption: Redemption, p: { state: UTxO; issuanceSeed: UTxO; issuer: Credential; recipient: string }): PartEntry[] {
  checkSeed(redemption.terms.issuanceSeed, p.issuanceSeed);
  assertModuleOutput(redemption, p.state);
  if (readInstrumentRedemption(p.state) !== 0n) throw new Error("An instrument that has redeemed units cannot be cancelled.");
  const repayment = redemption.terms.repayment;
  return [...authorizationParts(p.issuer, undefined),
    spend.pubKey({ utxo: p.issuanceSeed }),
    spend.plutus({ utxo: p.state, script: redemption.script, redeemer: { data: ctor(1, [addressToData(p.recipient)]) } }),
    mint.plutus({ script: redemption.script, assets: { [redemption.name]: -1n }, redeemer: { data: ctor(1) } }),
    ...(repayment ? servicePayout(p.recipient, repayment.paymentUnit, redemption.terms.supply * repayment.unitPrincipal, p.state.input, 1) : []),
    ...servicePayout(p.recipient, "lovelace", amountOf(p.state, "lovelace"), p.state.input, 2)];
}

export function redeemInstrumentParts(p: Omit<CustodySpend, keyof InstrumentBinding> & { redemption: Redemption; scriptReference: UTxO; quantity: bigint; recipient: string }): PartEntry[] {
  const { redemption, quantity, holding, state, window } = p;
  const { instrument, deployment, terms } = redemption;
  checkWindow(window);
  const { token, units } = instrumentAmount(redemption, holding);
  const { stakeCredentialHash: holder } = deserializeAddress(holding.output.address);
  if (!holder || holding.output.address !== issuerHoldingAddress(deployment, holder) || quantity <= 0n || quantity > units) throw new Error("Use a holder-controlled instrument output and valid burn quantity.");
  const retired = readInstrumentRedemption(state) + quantity;
  if (retired > terms.supply || (terms.repayment && window.from < terms.repayment.dueAt)) throw new Error("Redemption exceeds the supply or maturity has not arrived.");
  const core = deployment.core;
  if (p.scriptReference.output.scriptHash && p.scriptReference.output.scriptHash !== redemption.hash) {
    throw new Error("The reference output carries a different redemption validator.");
  }
  const witness = { reference: p.scriptReference, scriptHash: redemption.hash, version: instrument.issuance.version };
  const partial = units - quantity;
  return [...issuerTransferSpendParts(transferContext({ ...redemption, ...p }), [instrument.issuance, core.issuanceLogic]),
    ...updateModuleParts({ module: redemption, state, script: witness, lovelace: p.lovelace, assets: repaymentReserve(redemption, retired),
      datum: mConStr0([retired]), redeemer: () => mConStr0([]) }),
    mint.plutus({ script: instrument.mint, assets: { [instrument.assetName]: -quantity },
      redeemer: { data: tx => issuanceMintRedeemer(tx.referenceInput(deployment.refs.protocolParams)) } }),
    withdrawal.plutus({ script: core.issuanceLogic, amount: 0n, redeemer: {
      data: tx => issuanceLogicRedeemer([{ policy: instrument.policyId, index: tx.referenceInput(p.registry), proof: "ref" }]),
    } }),
    withdrawal.plutus({ script: witness, amount: 0n, redeemer: {
      data: tx => ctor(2, [tx.referenceInput(p.registry), outputRefToData(state.input), tx.output("serviceState"), holder, quantity, addressToData(p.recipient)]),
    } }),
    ...(partial > 0n ? [output({ address: holding.output.address, value: { lovelace: amountOf(holding, "lovelace"), [token]: partial } })] : []),
    ...(terms.repayment ? servicePayout(p.recipient, terms.repayment.paymentUnit, quantity * terms.repayment.unitPrincipal, state.input, 0) : []),
    referenceInput({ utxo: p.registry })];
}
