import {
  deserializeAddress, deserializeDatum, mConStr0, mConStr1, mint, output, referenceInput,
  spend, validity, type Data, type PartEntry, type PlutusScript, type PlutusScriptInput, type RedeemerContext, type UTxO,
} from "@meshsdk/core";
import {
  applyScript, authorizationParts, nftNameFromRef, outputRefToData, scriptAddressOf, scriptHashOf,
  type CoreDeployment,
} from "@contracts-library/meshjs";
import { bundledBlueprint, findValidator, type Blueprint } from "./blueprint.js";
import { issuerHoldingAddress, verifyIssuerRegistration, type IssuerPolicy } from "./issuer.js";

export const checkpointMarker = "636865636b706f696e74";
export const holderLimit = 64;
export const isStakeHash = (value: string) => /^[a-f0-9]{56}$/.test(value);
export type ValidityWindow = { from: number; until: number };
export type ModuleOutput = { script: PlutusScript; hash: string; address: string; name: string; unit: string };
export type InstrumentBinding = { deployment: CoreDeployment; instrument: IssuerPolicy };

export function serviceModule(networkId: 0 | 1, blueprint: Blueprint | null, title: string, params: Data[], name: string): ModuleOutput {
  if (!blueprint) throw new Error("Build the servicing blueprint first.");
  const script = applyScript(findValidator(blueprint, title), params);
  const hash = scriptHashOf(script);
  return { script, hash, address: scriptAddressOf(hash, networkId), name, unit: hash + name };
}

export function bindingData({ deployment, instrument }: InstrumentBinding): Data {
  return mConStr0([instrument.policyId, instrument.assetName, deployment.core.registryNodeCs, instrument.settingsPolicy]);
}

export function checkKey(hash: string) {
  if (!isStakeHash(hash)) throw new Error("Expected a 28-byte key hash.");
}

export function checkWindow(window: ValidityWindow) {
  if (!Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.until) || window.from < 0 || window.until <= window.from) {
    throw new Error("Supply a finite transaction validity window.");
  }
}

export function checkSeed(seed: UTxO["input"], utxo: UTxO) {
  if (seed.txHash !== utxo.input.txHash || seed.outputIndex !== utxo.input.outputIndex) throw new Error("Use the module's reserved seed.");
}

export function keyParts(hash: string): PartEntry[] {
  checkKey(hash);
  return authorizationParts({ kind: "key", hash }, undefined);
}

export const ctor = (alternative: number, fields: Data[] = []): Data => ({ alternative, fields });
export const unitAsset = (unit: string) => {
  if (unit === "lovelace") return mConStr0(["", ""]);
  if (!/^[a-f0-9]{56}(?:[a-f0-9]{2}){0,32}$/.test(unit)) throw new Error("Use a native token policy and asset name.");
  return mConStr0([unit.slice(0, 56), unit.slice(56)]);
};
export const amountOf = (utxo: UTxO, unit: string) => BigInt(utxo.output.amount.find(asset => asset.unit === unit)?.quantity ?? "0");

export function assertModuleOutput(module: ModuleOutput, utxo: UTxO, unit = module.unit) {
  if (utxo.output.address !== module.address || amountOf(utxo, unit) !== 1n || !utxo.output.plutusData) {
    throw new Error("Expected the authenticated module output.");
  }
}

export function initModuleParts(p: { module: ModuleOutput; seed: UTxO; datum: Data; redeemer: (tx: RedeemerContext) => Data; assets?: Record<string, bigint>; lovelace?: bigint }): PartEntry[] {
  return [spend.pubKey({ utxo: p.seed }), mint.plutus({ script: p.module.script, assets: { [p.module.name]: 1n }, redeemer: { data: p.redeemer } }),
    output({ address: p.module.address, label: "serviceState", value: {
      ...p.assets, [p.module.unit]: 1n, ...(p.lovelace === undefined ? {} : { lovelace: p.lovelace }),
    }, datum: { type: "inline", data: p.datum } }),
  ];
}

export function updateModuleParts(p: { module: ModuleOutput; state: UTxO; datum: Data; redeemer: (tx: RedeemerContext) => Data; assets?: Record<string, bigint>; lovelace?: bigint; releasedLovelace?: bigint; script?: PlutusScriptInput }): PartEntry[] {
  assertModuleOutput(p.module, p.state);
  const deposit = amountOf(p.state, "lovelace") - (p.releasedLovelace ?? 0n);
  if (p.lovelace !== undefined && p.lovelace < deposit) throw new Error("Keep the servicing state ADA deposit.");
  return [spend.plutus({ utxo: p.state, script: p.script ?? p.module.script, redeemer: { data: p.redeemer } }),
    output({ address: p.module.address, label: "serviceState", value: { ...p.assets, [p.module.unit]: 1n, lovelace: p.lovelace ?? deposit },
      datum: { type: "inline", data: p.datum } }),
  ];
}

export function servicePayout(address: string, unit: string, amount: bigint, input: UTxO["input"], kind: number): PartEntry[] {
  return amount > 0n ? [output({ address, label: `servicePayment${kind}`, value: { [unit]: amount },
    datum: { type: "inline", data: mConStr0([outputRefToData(input), kind]) } })] : [];
}

export type Constructor<T extends unknown[]> = { constructor: bigint; fields: T };
export type Bytes = { bytes: string };
export type Int = { int: bigint };
export type Bool = Constructor<[]>;
export type List<T> = { list: T[] };
export const readBool = (value: Bool) => value.constructor === 1n;
export const boolData = (value: boolean): Data => value ? mConStr1([]) : mConStr0([]);
export function datumFields<T extends unknown[]>(utxo: UTxO, length: number): T {
  if (!utxo.output.plutusData) throw new Error("Expected an inline datum.");
  const value = deserializeDatum<Constructor<T>>(utxo.output.plutusData);
  if (value.constructor !== 0n || value.fields.length !== length) throw new Error("Unexpected servicing datum.");
  return value.fields;
}

export type CheckpointHolder = { holder: string; units: bigint };
export type Snapshot = { recordAt: number; blockHash: string; holders: readonly CheckpointHolder[] };
export type CheckpointAuthority = ModuleOutput & InstrumentBinding & { seed: UTxO["input"]; administrator: string };
export type CheckpointReference = { authority: CheckpointAuthority; utxo: UTxO; name: string; snapshot: Snapshot };

export function prepareCheckpointAuthority(binding: InstrumentBinding, seed: UTxO["input"], administrator: string, blueprint = bundledBlueprint): CheckpointAuthority {
  checkKey(administrator);
  return { ...binding, seed, administrator, ...serviceModule(binding.deployment.config.networkId, blueprint,
    "checkpoint.mint", [outputRefToData(seed), bindingData(binding), administrator], checkpointMarker) };
}

/** Include an authorized instrument Settings launch or proposal in this transaction. */
export function attachCheckpointAuthorityParts(authority: CheckpointAuthority, seed: UTxO, registry: UTxO, lovelace?: bigint): PartEntry[] {
  checkSeed(authority.seed, seed);
  verifyIssuerRegistration(authority.deployment, authority.instrument, registry);
  return [...keyParts(authority.administrator), ...initModuleParts({ module: authority, seed, datum: authority.administrator, lovelace,
    redeemer: tx => mConStr0([tx.output("serviceState"), tx.referenceInput(registry)]) }), referenceInput({ utxo: registry })];
}

/** Sum a complete ledger snapshot of programmable outputs fetched for one confirmed block. */
export function checkpointHoldings(binding: InstrumentBinding, outputs: readonly UTxO[], excluded: ReadonlySet<string> = new Set()): CheckpointHolder[] {
  const holdings = new Map<string, bigint>();
  const seen = new Set<string>();
  for (const utxo of outputs) {
    const ref = `${utxo.input.txHash}#${utxo.input.outputIndex}`;
    if (seen.has(ref)) throw new Error("Duplicate checkpoint output.");
    seen.add(ref);
    const units = amountOf(utxo, binding.instrument.policyId + binding.instrument.assetName);
    if (units <= 0n) continue;
    const { stakeCredentialHash: holder } = deserializeAddress(utxo.output.address);
    if (!holder || excluded.has(holder) || issuerHoldingAddress(binding.deployment, holder) !== utxo.output.address) continue;
    holdings.set(holder, (holdings.get(holder) ?? 0n) + units);
  }
  return [...holdings].sort(([a], [b]) => a < b ? -1 : 1).map(([holder, units]) => ({ holder, units }));
}

export function publishCheckpointParts(authority: CheckpointAuthority, authorityUtxo: UTxO, seed: UTxO, snapshot: Snapshot, window: ValidityWindow, lovelace?: bigint) {
  assertModuleOutput(authority, authorityUtxo);
  checkWindow(window);
  const holders = [...snapshot.holders].sort((a, b) => a.holder < b.holder ? -1 : 1);
  if (!/^[a-f0-9]{64}$/.test(snapshot.blockHash) || !Number.isSafeInteger(snapshot.recordAt) || snapshot.recordAt < 0 || snapshot.recordAt > window.from ||
      !holders.length || holders.length > holderLimit || holders.some((entry, ix) => !isStakeHash(entry.holder) || entry.units <= 0n || holders[ix - 1]?.holder === entry.holder)) {
    throw new Error("Invalid checkpoint date, block hash or holder weights.");
  }
  const name = nftNameFromRef(seed.input);
  const module = { ...authority, name, unit: authority.hash + name };
  const datum = mConStr0([bindingData(authority), authority.administrator, snapshot.recordAt, snapshot.blockHash,
    holders.map(({ holder, units }) => mConStr0([holder, units]))]);
  const parts = [...keyParts(authority.administrator), ...initModuleParts({ module, seed, datum, lovelace,
    redeemer: tx => mConStr1([tx.output("serviceState"), tx.referenceInput(authorityUtxo), outputRefToData(seed.input)]) }),
    referenceInput({ utxo: authorityUtxo }), validity(window)];
  return { name, unit: module.unit, parts };
}

export function readCheckpoint(authority: CheckpointAuthority, name: string, utxo: UTxO): CheckpointReference {
  if (!/^[a-f0-9]{64}$/.test(name)) throw new Error("Supply the checkpoint NFT name.");
  assertModuleOutput(authority, utxo, authority.hash + name);
  const [instrument, administrator, date, block, weights] = datumFields<[Constructor<[Bytes, Bytes, Bytes, Bytes]>, Bytes, Int, Bytes, List<Constructor<[Bytes, Int]>>]>(utxo, 5);
  if (administrator.bytes !== authority.administrator || instrument.fields[0].bytes !== authority.instrument.policyId ||
      instrument.fields[1].bytes !== authority.instrument.assetName || instrument.fields[2].bytes !== authority.deployment.core.registryNodeCs ||
      instrument.fields[3].bytes !== authority.instrument.settingsPolicy) throw new Error("The checkpoint belongs to a different instrument or issuer.");
  return { authority, utxo, name, snapshot: { recordAt: Number(date.int), blockHash: block.bytes,
    holders: weights.list.map(({ fields: [holder, units] }) => ({ holder: holder.bytes, units: units.int })) } };
}

export const checkpointData = (checkpoint: CheckpointReference): Data => mConStr0([checkpoint.authority.hash, checkpoint.name]);
export const snapshotWeight = (checkpoint: CheckpointReference, holder: string) => checkpoint.snapshot.holders.find(entry => entry.holder === holder)?.units ?? 0n;
