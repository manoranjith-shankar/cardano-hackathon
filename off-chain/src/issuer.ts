import {
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  mint,
  output,
  pubKeyAddress,
  referenceInput,
  serializeAddressObj,
  spend,
  validity,
  withdrawal,
  type Data,
  type PartEntry,
  type PlutusScript,
  type RedeemerContext,
  type UTxO,
} from "@meshsdk/core";
import {
  addressToData,
  applyScript,
  authorizationParts,
  baseSpendRedeemer,
  credentialToData,
  issuanceLogicRedeemer,
  issuanceMintRedeemer,
  registryInsertRedeemer,
  registryNodeToData,
  outputRefToData,
  settingsScriptAddress,
  SETTINGS_TOKEN_NAME,
  scriptAddressOf,
  scriptHashOf,
  transferAct,
  transferRedeemer,
  withdrawalIndexOf,
  type CoreDeployment,
  type Credential,
  type RegistryNode,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";
import { bundledBlueprint, findValidator, type Blueprint } from "./blueprint.js";

const unavailable = { kind: "key", hash: "" } as const;
const minAda = "2000000";
export const ISSUER_FACTORY_VERSION = "0.1.0";
export const ISSUER_FEE_FACTORY_VERSION = "0.2.0";
export const ISSUER_REDEMPTION_FACTORY_VERSION = "0.3.0";

export type IssuanceFee = { address: string; lovelace: bigint };
export type RepaymentTerms = { dueAt: number; paymentUnit: string; unitPrincipal: bigint };
export type RedemptionTerms = { seed: UTxO["input"]; repayment?: RepaymentTerms };

export type IssuerPolicy = {
  assetName: string;
  issuance: PlutusScript;
  transfer: PlutusScript;
  disabled: PlutusScript;
  mint: PlutusScript;
  policyId: string;
  settingsPolicy: string;
  issuanceFee?: IssuanceFee;
  redemption?: RedemptionTerms & { supply: bigint; issuanceSeed: UTxO["input"] };
};

export function deriveIssuerPolicy(
  deployment: CoreDeployment,
  assetName: string,
  issuance: PlutusScript,
  transfer: PlutusScript,
  disabled: PlutusScript,
  settingsPolicy: string,
): IssuerPolicy {
  if (!/^(?:[0-9a-f]{2}){0,32}$/.test(assetName)) {
    throw new Error("Use a hex asset name of at most 32 bytes.");
  }
  const policy = applyScript(deployment.issuanceMintCode, [
    credentialToData({ kind: "script", hash: scriptHashOf(issuance) }),
    deployment.core.paramsPolicy,
  ]);
  return { assetName, issuance, transfer, disabled, mint: policy, policyId: scriptHashOf(policy), settingsPolicy };
}

export type InstrumentTerms = {
  settingsSeed: UTxO["input"];
  issuanceSeed: UTxO["input"];
  issuer: Credential;
  proposer: Credential;
  applier: Credential;
  applyDelay: number;
  assetName: string;
  initialSupply: bigint;
  enforceEligibility: boolean;
  enforceTransferStart: boolean;
  issuanceFee?: IssuanceFee;
  redemption?: RedemptionTerms;
};

export type IssuerInstrument = {
  policy: IssuerPolicy;
  settings: PlutusScript;
  settingsNft: string;
  settingsAddress: string;
};

export function prepareIssuerInstrument(deployment: CoreDeployment, terms: InstrumentTerms, blueprint: Blueprint | null = bundledBlueprint): IssuerInstrument {
  if (!blueprint) throw new Error("Build the Aiken blueprint before configuring an issuer.");
  if (terms.initialSupply <= 0n || !Number.isSafeInteger(terms.applyDelay) || terms.applyDelay < 0) {
    throw new Error("Initial supply must be positive and the application delay must be a nonnegative integer.");
  }
  if (terms.settingsSeed.txHash === terms.issuanceSeed.txHash && terms.settingsSeed.outputIndex === terms.issuanceSeed.outputIndex) {
    throw new Error("Use distinct settings and issuance seeds.");
  }
  const settings = applyScript(findValidator(blueprint, "instrument_settings.mint"), [
    outputRefToData(terms.settingsSeed), credentialToData(terms.proposer), credentialToData(terms.applier), terms.applyDelay, SETTINGS_TOKEN_NAME,
  ]);
  const settingsPolicy = scriptHashOf(settings);
  const base: Data[] = [settingsPolicy, SETTINGS_TOKEN_NAME, credentialToData(deployment.core.programmableLogicBaseCred), deployment.core.registryNodeCs];
  const transfer = applyScript(findValidator(blueprint, "transfer_rule.withdraw"), [
    ...base, mConStr0([aikenBool(terms.enforceEligibility), aikenBool(terms.enforceTransferStart)]),
  ]);
  const disabled = applyScript(findValidator(blueprint, "disabled_rule.withdraw"), ["7468697264"]);
  const fee = terms.issuanceFee;
  const redemption = terms.redemption;
  if (redemption && [terms.settingsSeed, terms.issuanceSeed].some(seed =>
    seed.txHash === redemption.seed.txHash && seed.outputIndex === redemption.seed.outputIndex)) {
    throw new Error("Use a separate redemption state seed.");
  }
  const repayment = redemption?.repayment;
  if (repayment && (!Number.isSafeInteger(repayment.dueAt) || repayment.dueAt < 0 || repayment.unitPrincipal <= 0n ||
      !/^[a-f0-9]{56}(?:[a-f0-9]{2}){0,32}$/.test(repayment.paymentUnit))) throw new Error("Invalid maturity repayment terms.");
  const issuanceTitle = redemption ? "redeemable_issuance.withdraw" : fee ? "issuance_fee_rule.withdraw" : "issuance_rule.withdraw";
  const issuance = applyScript(findValidator(blueprint, issuanceTitle), [
    ...base, outputRefToData(terms.issuanceSeed), credentialToData(terms.issuer), terms.assetName, terms.initialSupply,
    credentialToData({ kind: "script", hash: scriptHashOf(transfer) }),
    credentialToData({ kind: "script", hash: scriptHashOf(disabled) }),
    ...(redemption ? [
      outputRefToData(redemption.seed),
      repayment ? mConStr0([mConStr0([repayment.dueAt, mConStr0([repayment.paymentUnit.slice(0, 56), repayment.paymentUnit.slice(56)]), repayment.unitPrincipal])]) : mConStr1([]),
      fee ? mConStr0([mConStr0(issuanceFeeParameters(fee, deployment.config.networkId))]) : mConStr1([]),
    ] : fee ? issuanceFeeParameters(fee, deployment.config.networkId) : []),
  ]);
  const policy = deriveIssuerPolicy(deployment, terms.assetName, issuance, transfer, disabled, settingsPolicy);
  return {
    policy: { ...policy, ...(fee ? { issuanceFee: { ...fee } } : {}),
      ...(redemption ? { redemption: { ...redemption, supply: terms.initialSupply, issuanceSeed: terms.issuanceSeed } } : {}) },
    settings,
    settingsNft: settingsPolicy + SETTINGS_TOKEN_NAME,
    settingsAddress: settingsScriptAddress(settings, deployment.config.networkId),
  };
}

function issuanceFeeParameters(fee: IssuanceFee, networkId: number): Data[] {
  if (fee.lovelace <= 0n) throw new Error("The issuance fee must be positive.");
  const { pubKeyHash, stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(fee.address);
  if (!pubKeyHash || serializeAddressObj(pubKeyAddress(
    pubKeyHash, stakeCredentialHash || stakeScriptCredentialHash || undefined, Boolean(stakeScriptCredentialHash),
  ), networkId) !== fee.address) {
    throw new Error("Use a payment-key treasury address on the deployment network.");
  }
  return [addressToData(fee.address), fee.lovelace];
}

function aikenBool(value: boolean): Data {
  return value ? mConStr1([]) : mConStr0([]);
}

export function instrumentConfigData(p: { eligibleHolders: Credential[]; termsHash: string; transferStart: number | null }): Data {
  if (p.eligibleHolders.length > 64 || p.eligibleHolders.some(holder => !/^[0-9a-f]{56}$/.test(holder.hash))) {
    throw new Error("Provide up to 64 valid holder credentials.");
  }
  if (!/^[0-9a-f]{64}$/.test(p.termsHash) || (p.transferStart !== null && (!Number.isSafeInteger(p.transferStart) || p.transferStart < 0))) {
    throw new Error("Provide a 32-byte terms hash and an optional nonnegative start time.");
  }
  return mConStr0([
    p.eligibleHolders.map(credentialToData),
    p.termsHash,
    p.transferStart === null ? mConStr1([]) : mConStr0([p.transferStart]),
  ]);
}

export function issuerRegistryNode(policy: IssuerPolicy, next: string): RegistryNode {
  return {
    key: policy.policyId,
    next,
    mintingLogic: { kind: "script", hash: scriptHashOf(policy.issuance) },
    transferLogic: { kind: "script", hash: scriptHashOf(policy.transfer) },
    thirdPartyLogic: { kind: "script", hash: scriptHashOf(policy.disabled) },
    unfrackingLogic: unavailable,
    globalStateCs: policy.settingsPolicy,
  };
}

type WireData = { constructor: bigint; fields: WireData[] } | { bytes: string };

function fields(value: WireData, length: number): WireData[] {
  if (!("fields" in value) || value.constructor !== 0n || value.fields.length !== length) {
    throw new Error("Unexpected CIP-113 registry datum.");
  }
  return value.fields;
}

function bytes(value: WireData): string {
  if (!("bytes" in value)) throw new Error("Expected a byte string in the registry datum.");
  return value.bytes;
}

function credential(value: WireData): Credential {
  if (!("fields" in value) || value.fields.length !== 1 || ![0n, 1n].includes(value.constructor)) {
    throw new Error("Invalid CIP-113 registry credential.");
  }
  return { kind: value.constructor === 0n ? "key" : "script", hash: bytes(value.fields[0]) };
}

export function readIssuerRegistryNode(deployment: CoreDeployment, utxo: UTxO): RegistryNode {
  const address = scriptAddressOf(deployment.core.registryNodeCs, deployment.config.networkId);
  const datum = utxo.output.plutusData;
  if (utxo.output.address !== address || !datum) throw new Error("Expected an inline datum at the CIP-113 registry.");
  const [keyData, next, issuance, transfer, thirdParty, unfracking, state] = fields(deserializeDatum<WireData>(datum), 7);
  const key = bytes(keyData);
  if (!utxo.output.amount.some(asset => asset.unit === deployment.core.registryNodeCs + key && asset.quantity === "1")) {
    throw new Error("The output does not hold the authentic registry node token.");
  }
  return { key, next: bytes(next), mintingLogic: credential(issuance), transferLogic: credential(transfer), thirdPartyLogic: credential(thirdParty), unfrackingLogic: credential(unfracking), globalStateCs: bytes(state) };
}

export function verifyIssuerRegistration(deployment: CoreDeployment, policy: IssuerPolicy, utxo: UTxO): RegistryNode {
  const derived = deriveIssuerPolicy(deployment, policy.assetName, policy.issuance, policy.transfer, policy.disabled, policy.settingsPolicy);
  if (derived.policyId !== policy.policyId || derived.mint.code !== policy.mint.code) {
    throw new Error("The instrument issuance policy does not match its supplied scripts.");
  }
  const actual = readIssuerRegistryNode(deployment, utxo);
  const expected = issuerRegistryNode(policy, actual.next);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("The registered scripts do not match the instrument.");
  return actual;
}

export function describeIssuerInstrument(deployment: CoreDeployment, terms: InstrumentTerms, registeredNode: UTxO) {
  const instrument = prepareIssuerInstrument(deployment, terms);
  verifyIssuerRegistration(deployment, instrument.policy, registeredNode);
  const { initialSupply, issuanceFee, redemption, ...parameters } = terms;
  return {
    factoryVersion: redemption ? ISSUER_REDEMPTION_FACTORY_VERSION : issuanceFee ? ISSUER_FEE_FACTORY_VERSION : ISSUER_FACTORY_VERSION,
    networkId: deployment.config.networkId,
    registryPolicyId: deployment.core.registryNodeCs,
    policyId: instrument.policy.policyId,
    assetName: instrument.policy.assetName,
    settingsNft: instrument.settingsNft,
    settingsAddress: instrument.settingsAddress,
    initialSupply: initialSupply.toString(),
    parameters: {
      ...parameters, initialSupply: initialSupply.toString(),
      ...(issuanceFee ? { issuanceFee: { address: issuanceFee.address, lovelace: issuanceFee.lovelace.toString() } } : {}),
      ...(redemption ? { redemption: { seed: redemption.seed, ...(redemption.repayment ? {
        repayment: { ...redemption.repayment, unitPrincipal: redemption.repayment.unitPrincipal.toString() },
      } : {}) } } : {}),
    },
    rules: { eligibility: terms.enforceEligibility, transferStart: terms.enforceTransferStart },
    registration: registeredNode.input,
  };
}

type ModuleAction = { data: Data | ((tx: RedeemerContext) => Data); references?: UTxO[] };

export function issuerIssueAction(settings: UTxO, node: UTxO): ModuleAction {
  return { references: [settings], data: tx => mConStr1([tx.referenceInput(settings), mConStr0([tx.referenceInput(node)])]) };
}

export function issuerTransferAction(settings: UTxO, node: UTxO): ModuleAction {
  return { references: [settings], data: tx => mConStr0([tx.referenceInput(settings), tx.referenceInput(node)]) };
}

function moduleWithdrawal(script: PlutusScript, action: ModuleAction): PartEntry[] {
  return [
    withdrawal.plutus({ script, amount: 0n, redeemer: { data: action.data } }),
    ...(action.references ?? []).map(utxo => referenceInput({ utxo })),
  ];
}

export function registerIssuerParts(p: {
  deployment: CoreDeployment; policy: IssuerPolicy; covering: UTxO;
  issuer: Credential;
}): PartEntry[] {
  const { deployment: d, policy, covering } = p;
  const previous = readIssuerRegistryNode(d, covering);
  if (!(previous.key < policy.policyId && policy.policyId < previous.next)) {
    throw new Error("The supplied registry node does not cover this policy.");
  }
  const node = issuerRegistryNode(policy, previous.next);
  return [
    authorizationParts(p.issuer, undefined),
    spend.plutus({ utxo: covering, script: d.core.registry, redeemer: { data: mConStr0([]) } }),
    mint.plutus({ script: d.core.registry, redeemer: { data: registryInsertRedeemer(policy.policyId, node.mintingLogic) }, assets: { [policy.policyId]: 1n } }),
    ...moduleWithdrawal(policy.issuance, { data: tx => mConStr0([tx.output("issuerRegistryNode")]) }),
    ...[{ ...previous, next: policy.policyId }, node].map((value, i) => output({
      address: covering.output.address,
      ...(i === 1 ? { label: "issuerRegistryNode" } : {}),
      value: i === 0 ? covering.output.amount : { [d.core.registryNodeCs + value.key]: 1n },
      datum: { type: "inline", data: registryNodeToData(value) },
    })),
    referenceInput({ utxo: d.refs.cborHex }),
  ];
}

export function issuerHoldingAddress(deployment: CoreDeployment, owner: string | Credential): string {
  const credential = typeof owner === "string" ? { kind: "key", hash: owner } : owner;
  if (!/^[0-9a-f]{56}$/.test(credential.hash)) throw new Error("Expected a stake credential hash.");
  return scriptAddressOf(scriptHashOf(deployment.core.programmableLogicBase), deployment.config.networkId, {
    hash: credential.hash, isScript: credential.kind === "script",
  });
}

export function issueInitialParts(p: {
  deployment: CoreDeployment; policy: IssuerPolicy; node: UTxO; seed: UTxO;
  issuer: Credential; allocations: { owner: string | Credential; quantity: bigint }[]; issueAction: ModuleAction;
  redemptionState?: UTxO;
}): PartEntry[] {
  const { deployment: d, policy, node } = p;
  verifyIssuerRegistration(d, policy, node);
  if (!p.allocations.length || p.allocations.some(({ quantity }) => quantity <= 0n)) {
    throw new Error("Every initial allocation needs a positive quantity.");
  }
  const fee = policy.issuanceFee;
  if (policy.redemption && !p.redemptionState) throw new Error("Fund and reference the redemption state before issuing.");
  return [
    authorizationParts(p.issuer, undefined),
    spend.pubKey({ utxo: p.seed }),
    mint.plutus({ script: policy.mint, redeemer: { data: tx => issuanceMintRedeemer(tx.referenceInput(d.refs.protocolParams)) }, assets: { [policy.assetName]: p.allocations.reduce((sum, a) => sum + a.quantity, 0n) } }),
    ...moduleWithdrawal(policy.issuance, p.issueAction),
    withdrawal.plutus({ script: d.core.issuanceLogic, amount: 0n, redeemer: {
      data: tx => issuanceLogicRedeemer([{ policy: policy.policyId, index: tx.referenceInput(node), proof: "ref" }]),
    } }),
    ...p.allocations.map(a => output({ address: issuerHoldingAddress(d, a.owner), value: { lovelace: BigInt(minAda), [policy.policyId + policy.assetName]: a.quantity } })),
    ...(fee ? [output({
      address: fee.address,
      value: { lovelace: fee.lovelace },
      datum: { type: "inline", data: mConStr0([policy.policyId]) },
    })] : []),
    referenceInput({ utxo: d.refs.protocolParams }),
    referenceInput({ utxo: node }),
    ...(p.redemptionState ? [referenceInput({ utxo: p.redemptionState })] : []),
  ];
}

export type IssuerTransfer = {
  deployment: CoreDeployment; policy: IssuerPolicy; node: UTxO; holding: UTxO;
  recipient: string | Credential; quantity?: bigint; transferAction: ModuleAction; validFrom: number; expiresAt: number;
  ownerAuthorizer?: ScriptAuthorizer;
};

export function issuerTransferParts(p: IssuerTransfer): PartEntry[] {
  const { deployment: d, policy, holding } = p;
  const tokens = holding.output.amount.filter(a => a.unit !== "lovelace");
  if (tokens.length !== 1 || tokens[0].unit !== policy.policyId + policy.assetName || holding.output.plutusData || holding.output.dataHash || holding.output.scriptRef) {
    throw new Error("This builder requires a datum-free holding containing only this instrument.");
  }
  const { unit, quantity } = tokens[0];
  const balance = BigInt(quantity);
  const transferQuantity = p.quantity ?? balance;
  if (transferQuantity <= 0n || transferQuantity > balance) {
    throw new Error("The transfer quantity must be positive and covered by the holding.");
  }
  const recipientAddress = issuerHoldingAddress(d, p.recipient);
  const holdingOutputs = transferQuantity === balance
    ? [output({ address: recipientAddress, value: holding.output.amount })]
    : [
        output({ address: recipientAddress, value: { [unit]: transferQuantity } }),
        output({
          address: holding.output.address,
          value: holding.output.amount.map(asset => asset.unit === unit
            ? { ...asset, quantity: (balance - transferQuantity).toString() }
            : asset),
        }),
      ];
  return [...issuerTransferSpendParts(p), ...holdingOutputs];
}

/** The CIP-113 spending and authorization chain shared by transfers and burns. */
export function issuerTransferSpendParts(p: Omit<IssuerTransfer, "recipient" | "quantity">, extraWithdrawals: readonly PlutusScript[] = []): PartEntry[] {
  const { deployment: d, policy, node, holding } = p;
  verifyIssuerRegistration(d, policy, node);
  const { stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(holding.output.address);
  const owner: Credential = stakeScriptCredentialHash
    ? { kind: "script", hash: stakeScriptCredentialHash }
    : { kind: "key", hash: stakeCredentialHash };
  if (!owner.hash || holding.output.address !== issuerHoldingAddress(d, owner)) throw new Error("Expected a programmable holding with a stake credential.");
  if (!Number.isSafeInteger(p.validFrom) || !Number.isSafeInteger(p.expiresAt) || p.expiresAt <= p.validFrom) {
    throw new Error("Supply a finite, non-empty transfer validity window.");
  }
  const dispatcher = { hash: d.core.programmableLogicGlobalHash, isScript: true };
  if (owner.kind === "script" && (!p.ownerAuthorizer || p.ownerAuthorizer.manual)) {
    throw new Error("Supply the holding's script authorizer.");
  }
  const holdingAuthorization = authorizationParts(owner, p.ownerAuthorizer);
  const withdrawals = [dispatcher, ...[d.core.transfer, policy.transfer, ...extraWithdrawals].map(script => ({ hash: scriptHashOf(script), isScript: true }))];
  if (owner.kind === "script") withdrawals.push({ hash: owner.hash, isScript: true });
  const unique = [...new Map(withdrawals.map(credential => [credential.hash, credential])).values()];
  const index = withdrawalIndexOf(unique, dispatcher);
  return [
    spend.plutus({ utxo: holding, script: d.core.programmableLogicBase, redeemer: { data: tx => baseSpendRedeemer(tx.referenceInput(d.refs.protocolParams), index) } }),
    withdrawal.plutus({ script: d.core.programmableLogicGlobal, amount: 0n, redeemer: { data: transferAct() } }),
    withdrawal.plutus({ script: d.core.transfer, amount: 0n, redeemer: { data: tx => transferRedeemer([{ nodeIdx: tx.referenceInput(node) }]) } }),
    ...moduleWithdrawal(policy.transfer, p.transferAction),
    ...holdingAuthorization,
    referenceInput({ utxo: d.refs.protocolParams }),
    referenceInput({ utxo: node }),
    validity({ from: p.validFrom, until: p.expiresAt }),
  ];
}

/** Build with the buyer as the fee payer. Both wallets sign the same body. */
export function issuerSettlementParts(p: IssuerTransfer & { sellerAddress: string; priceLovelace: bigint }): PartEntry[] {
  if (p.priceLovelace <= 0n || !deserializeAddress(p.sellerAddress).pubKeyHash) {
    throw new Error("Settlement requires a positive price and a seller wallet address.");
  }
  return [...issuerTransferParts(p), output({ address: p.sellerAddress, value: { lovelace: p.priceLovelace } })];
}
