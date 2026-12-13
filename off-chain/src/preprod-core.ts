import { createHash } from "node:crypto";
import {
  BlockfrostProvider,
  deserializeDatum,
  mConStr0,
  type Data,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";
import { normalizePlutusScript } from "@meshsdk/core-cst";
import {
  applyScript,
  cip113PlutusVersion,
  credentialToData,
  scriptAddressOf,
  scriptHashOf,
  unwrapCborBytes,
  type CoreConfig,
  type CoreDeployment,
  type CoreScripts,
  type Credential,
  type OneShot,
} from "@contracts-library/meshjs";
import { findValidator, type Blueprint } from "./blueprint.js";
import { readIssuerRegistryNode } from "./issuer.js";

const PLATFORM_COMMIT = "075934e488d973ef59df72a43c08c6121a9631f4";
const RESOURCES_BASE_URL = `https://raw.githubusercontent.com/cardano-foundation/cip113-programmable-tokens-platform/${PLATFORM_COMMIT}/src/programmable-tokens-offchain-java/src/main/resources`;

export const PREPROD_BOOTSTRAP_URL = `${RESOURCES_BASE_URL}/protocol-bootstraps-preprod.json`;
export const PREPROD_BLUEPRINT_URL = `${RESOURCES_BASE_URL}/plutus.json`;

const PREPROD_BOOTSTRAP_SHA256 = "8bff710689b7db06d23be44d0d9c2a813f393ee2eb40f0fb413db0ad4b3d9e25";
const PREPROD_BLUEPRINT_SHA256 = "b6c8cb096a15e02f1b9c719fb8c617b624c1aa7719f2258d45faa3e8f144e7b9";

const REQUIRED_SCHEMA_VERSION = 3;
const REQUIRED_BLUEPRINT_TITLE = "cardano-foundation/cip113-programmable-tokens";
const REQUIRED_BLUEPRINT_VERSION = "0.0.1";
const REQUIRED_PLUTUS_VERSION = "v3";
const PREPROD_NETWORK_ID = 0 as const;

const PROTOCOL_PARAMS_TOKEN_HEX = Buffer.from("ProtocolParams", "utf8").toString("hex");
const ISSUANCE_CBOR_HEX_TOKEN_HEX = Buffer.from("IssuanceCborHex", "utf8").toString("hex");
const TEMPLATE_PROBE_HASHES = ["00".repeat(28), "a5".repeat(28)] as const;

type BootstrapEntry = {
  schemaVersion: number;
  txHash: string;
  protocolParams: { txInput: OneShot; policyId: string; utxo: OneShot };
  programmableLogicBase: { scriptHash: string };
  transfer: { scriptHash: string };
  thirdParty: { scriptHash: string };
  unfracking: { scriptHash: string };
  programmableLogicGlobal: { scriptHash: string; unfrackingParameter: string };
  maxInlineDatumBytes: number;
  issuanceLogic: { scriptHash: string };
  upgradeMultisig: { scriptHash: string; txInput: OneShot; utxo: OneShot };
  upgradeAuthority: { type: string; hash: string };
  issuance: { txInput: OneShot; policyId: string; alwaysFailScriptHash: string };
  registry: { txInput: OneShot; issuanceScriptHash: string; scriptHash: string };
};

type VerifiedBlueprint = Blueprint & {
  preamble?: {
    title?: unknown;
    version?: unknown;
    plutusVersion?: unknown;
  };
};

type WireData = { constructor: bigint; fields: WireData[] } | { bytes: string };

function isHex(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length === length && /^[0-9a-f]+$/i.test(value);
}

function normalizeHash(value: unknown, label: string): string {
  if (!isHex(value, 56)) {
    throw new Error(`Invalid 28-byte hex hash for ${label}.`);
  }
  return value.toLowerCase();
}

function normalizeOneShot(value: unknown, label: string): OneShot {
  const ref = value as Partial<OneShot> | undefined;
  if (!ref || !isHex(ref.txHash, 64) || !Number.isSafeInteger(ref.outputIndex) || ref.outputIndex! < 0) {
    throw new Error(`Invalid output reference for ${label}.`);
  }
  return { txHash: ref.txHash.toLowerCase(), outputIndex: ref.outputIndex! };
}

function outputRefData(ref: OneShot): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

async function fetchVerifiedJson<T>(url: string, expectedSha256: string, label: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${label} (${response.status} ${response.statusText}).`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new Error(`${label} SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}.`);
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

function validateBootstrap(raw: unknown): BootstrapEntry {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Official preprod bootstrap manifest is empty or invalid.");
  }
  const seen = new Set<string>();
  for (const item of raw) {
    const entry = item as Partial<BootstrapEntry> | null;
    if (!entry || entry.schemaVersion !== REQUIRED_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported CIP-113 bootstrap schemaVersion=${String(entry?.schemaVersion ?? "none")}; expected ${REQUIRED_SCHEMA_VERSION}.`,
      );
    }
    if (!isHex(entry.txHash, 64)) {
      throw new Error("Preprod bootstrap entry is missing a valid 32-byte txHash.");
    }
    const txHash = entry.txHash.toLowerCase();
    if (seen.has(txHash)) {
      throw new Error(`Duplicate bootstrap txHash ${txHash}.`);
    }
    seen.add(txHash);
  }

  const entry = raw[0] as BootstrapEntry;
  if (!Number.isSafeInteger(entry.maxInlineDatumBytes) || entry.maxInlineDatumBytes <= 0) {
    throw new Error("Invalid maxInlineDatumBytes in preprod bootstrap.");
  }

  const paramsPolicy = normalizeHash(entry.protocolParams?.policyId, "protocolParams.policyId");
  const cborHexCs = normalizeHash(entry.issuance?.policyId, "issuance.policyId");
  const registryIssuance = normalizeHash(entry.registry?.issuanceScriptHash, "registry.issuanceScriptHash");
  if (registryIssuance !== cborHexCs) {
    throw new Error(
      `Bootstrap mismatch: registry.issuanceScriptHash (${registryIssuance}) !== issuance.policyId (${cborHexCs}).`,
    );
  }
  const upgradeHash = normalizeHash(entry.upgradeMultisig?.scriptHash, "upgradeMultisig.scriptHash");
  const authorityHash = normalizeHash(entry.upgradeAuthority?.hash, "upgradeAuthority.hash");
  if (entry.upgradeAuthority?.type !== "script" || authorityHash !== upgradeHash) {
    throw new Error("Bootstrap mismatch: upgradeAuthority does not match upgradeMultisig.scriptHash.");
  }

  return {
    schemaVersion: entry.schemaVersion,
    txHash: entry.txHash.toLowerCase(),
    protocolParams: {
      txInput: normalizeOneShot(entry.protocolParams?.txInput, "protocolParams.txInput"),
      policyId: paramsPolicy,
      utxo: normalizeOneShot(entry.protocolParams?.utxo, "protocolParams.utxo"),
    },
    programmableLogicBase: {
      scriptHash: normalizeHash(entry.programmableLogicBase?.scriptHash, "programmableLogicBase.scriptHash"),
    },
    transfer: {
      scriptHash: normalizeHash(entry.transfer?.scriptHash, "transfer.scriptHash"),
    },
    thirdParty: {
      scriptHash: normalizeHash(entry.thirdParty?.scriptHash, "thirdParty.scriptHash"),
    },
    unfracking: {
      scriptHash: normalizeHash(entry.unfracking?.scriptHash, "unfracking.scriptHash"),
    },
    programmableLogicGlobal: {
      scriptHash: normalizeHash(entry.programmableLogicGlobal?.scriptHash, "programmableLogicGlobal.scriptHash"),
      unfrackingParameter: normalizeHash(
        entry.programmableLogicGlobal?.unfrackingParameter,
        "programmableLogicGlobal.unfrackingParameter",
      ),
    },
    maxInlineDatumBytes: entry.maxInlineDatumBytes,
    issuanceLogic: {
      scriptHash: normalizeHash(entry.issuanceLogic?.scriptHash, "issuanceLogic.scriptHash"),
    },
    upgradeMultisig: {
      scriptHash: upgradeHash,
      txInput: normalizeOneShot(entry.upgradeMultisig?.txInput, "upgradeMultisig.txInput"),
      utxo: normalizeOneShot(entry.upgradeMultisig?.utxo, "upgradeMultisig.utxo"),
    },
    upgradeAuthority: {
      type: entry.upgradeAuthority.type,
      hash: authorityHash,
    },
    issuance: {
      txInput: normalizeOneShot(entry.issuance?.txInput, "issuance.txInput"),
      policyId: cborHexCs,
      alwaysFailScriptHash: normalizeHash(
        entry.issuance?.alwaysFailScriptHash,
        "issuance.alwaysFailScriptHash",
      ),
    },
    registry: {
      txInput: normalizeOneShot(entry.registry?.txInput, "registry.txInput"),
      issuanceScriptHash: registryIssuance,
      scriptHash: normalizeHash(entry.registry?.scriptHash, "registry.scriptHash"),
    },
  };
}

function validateBlueprint(raw: unknown): VerifiedBlueprint {
  const blueprint = raw as VerifiedBlueprint | null;
  if (!blueprint || !Array.isArray(blueprint.validators)) {
    throw new Error("Official CIP-113 plutus.json blueprint is invalid.");
  }
  const { preamble } = blueprint;
  if (
    preamble?.title !== REQUIRED_BLUEPRINT_TITLE ||
    preamble?.version !== REQUIRED_BLUEPRINT_VERSION ||
    preamble?.plutusVersion !== REQUIRED_PLUTUS_VERSION
  ) {
    throw new Error(
      `Blueprint version mismatch: expected ${REQUIRED_BLUEPRINT_TITLE} ${REQUIRED_BLUEPRINT_VERSION} (${REQUIRED_PLUTUS_VERSION}), ` +
        `got ${String(preamble?.title)} ${String(preamble?.version)} (${String(preamble?.plutusVersion)}).`,
    );
  }
  return blueprint;
}

function deriveVerifiedScript(
  blueprint: Blueprint,
  title: string,
  params: Data[],
  expectedHash: string,
  label: string,
): PlutusScript {
  const compiledCode = findValidator(blueprint, title);
  const script = applyScript(compiledCode, params);
  const actualHash = scriptHashOf(script).toLowerCase();
  if (actualHash !== expectedHash) {
    throw new Error(`Script hash mismatch for ${label}: expected ${expectedHash}, derived ${actualHash}.`);
  }
  return script;
}

function isBlockfrostNotFound(error: unknown): boolean {
  const checkObject = (obj: unknown): boolean => {
    if (!obj || typeof obj !== "object") return false;
    const record = obj as { status?: unknown; status_code?: unknown; data?: { status_code?: unknown }; response?: { status?: unknown } };
    return (
      record.status === 404 ||
      record.status_code === 404 ||
      record.data?.status_code === 404 ||
      record.response?.status === 404
    );
  };
  if (typeof error === "string") {
    try {
      return checkObject(JSON.parse(error));
    } catch {
      return false;
    }
  }
  if (error instanceof Error) {
    if (checkObject(error)) return true;
    try {
      return checkObject(JSON.parse(error.message));
    } catch {
      return false;
    }
  }
  return checkObject(error);
}

async function resolveAlwaysFailScript(provider: BlockfrostProvider, expectedHash: string): Promise<PlutusScript> {
  try {
    const response = (await provider.get(`scripts/${expectedHash}/cbor`)) as { cbor?: unknown } | null;
    if (typeof response?.cbor === "string" && response.cbor.length > 0) {
      const normalized: PlutusScript = {
        code: normalizePlutusScript(response.cbor, "DoubleCBOR"),
        version: cip113PlutusVersion,
      };
      const actualHash = scriptHashOf(normalized).toLowerCase();
      if (actualHash !== expectedHash) {
        throw new Error(`alwaysFail CBOR hash mismatch: expected ${expectedHash}, got ${actualHash}.`);
      }
      return normalized;
    }
    return { code: "", version: cip113PlutusVersion };
  } catch (error) {
    // An unspent lock-only script never appears in a witness set or ref script, so Blockfrost returns 404.
    if (isBlockfrostNotFound(error)) {
      return { code: "", version: cip113PlutusVersion };
    }
    throw error;
  }
}

async function fetchLiveNftUtxo(
  provider: BlockfrostProvider,
  address: string,
  unit: string,
  label: string,
): Promise<UTxO> {
  const utxos = await provider.fetchAddressUTxOs(address, unit);
  const matching = utxos.filter(
    (utxo) =>
      utxo.output.address === address &&
      utxo.output.amount.some((asset) => asset.unit === unit && asset.quantity === "1"),
  );
  if (matching.length !== 1) {
    throw new Error(
      `Expected 1 live ${label} NFT (${unit}) at ${address}, found ${matching.length}.`,
    );
  }
  const utxo = matching[0];
  if (!utxo.output.plutusData) {
    throw new Error(`Live ${label} UTxO at ${address} is missing its inline datum.`);
  }
  return utxo;
}

function expectConstr(value: WireData, constructor: bigint, length: number, label: string): WireData[] {
  if (!("fields" in value) || value.constructor !== constructor || value.fields.length !== length) {
    throw new Error(`Unexpected ${label} inline datum structure.`);
  }
  return value.fields;
}

function expectBytes(value: WireData, label: string): string {
  if (!("bytes" in value) || typeof value.bytes !== "string") {
    throw new Error(`Expected byte string in ${label} inline datum.`);
  }
  return value.bytes.toLowerCase();
}

function expectCredential(value: WireData, label: string): Credential {
  if (!("fields" in value) || value.fields.length !== 1 || (value.constructor !== 0n && value.constructor !== 1n)) {
    throw new Error(`Expected credential in ${label} inline datum.`);
  }
  return {
    kind: value.constructor === 0n ? "key" : "script",
    hash: expectBytes(value.fields[0], label),
  };
}

function verifyProtocolParamsDatum(utxo: UTxO, core: CoreScripts): void {
  const fields = expectConstr(deserializeDatum<WireData>(utxo.output.plutusData!), 0n, 6, "ProtocolParams");
  const expected: [string, Credential][] = [
    ["programmableLogicGlobalCred", { kind: "script", hash: core.programmableLogicGlobalHash }],
    ["issuanceLogicCred", { kind: "script", hash: core.issuanceLogicHash }],
    ["transferCred", { kind: "script", hash: core.transferHash }],
    ["thirdPartyCred", { kind: "script", hash: core.thirdPartyHash }],
    ["upgradeCred", { kind: "script", hash: core.upgradeMultisigHash }],
  ];
  for (let i = 0; i < expected.length; i++) {
    const [fieldName, want] = expected[i];
    const actual = expectCredential(fields[i], `ProtocolParams.${fieldName}`);
    if (actual.kind !== want.kind || actual.hash !== want.hash) {
      throw new Error(
        `Live ProtocolParams.${fieldName} mismatch: expected ${want.kind}:${want.hash}, got ${actual.kind}:${actual.hash}.`,
      );
    }
  }
  const pending = fields[5];
  if (!("fields" in pending) || (pending.constructor === 1n ? pending.fields.length !== 0 : pending.constructor !== 0n || pending.fields.length !== 1)) {
    throw new Error("Unexpected ProtocolParams.pendingUpgradeCred shape.");
  }
  if (pending.constructor === 0n) {
    expectCredential(pending.fields[0], "ProtocolParams.pendingUpgradeCred");
  }
}

function verifyIssuerTemplateCompatibility(
  cborHexUtxo: UTxO,
  issuanceMintCode: string,
  paramsPolicy: string,
): void {
  const [prefixData, postfixData] = expectConstr(
    deserializeDatum<WireData>(cborHexUtxo.output.plutusData!),
    0n,
    2,
    "IssuanceCborHex",
  );
  const prefix = expectBytes(prefixData, "IssuanceCborHex.prefix");
  const postfix = expectBytes(postfixData, "IssuanceCborHex.postfix");
  if (!prefix || !postfix || prefix.length % 2 !== 0 || postfix.length % 2 !== 0) {
    throw new Error("Live IssuanceCborHex template prefix/postfix are invalid.");
  }

  for (const probe of TEMPLATE_PROBE_HASHES) {
    const applied = applyScript(issuanceMintCode, [credentialToData({ kind: "script", hash: probe }), paramsPolicy]);
    const singleCbor = unwrapCborBytes(applied.code).toLowerCase();
    if (singleCbor !== `${prefix}${probe}${postfix}`) {
      throw new Error(
        "Issuer template incompatibility: live IssuanceCborHex template does not reconstruct verified issuance_mint.",
      );
    }
  }
}

function verifyOriginNode(deployment: CoreDeployment): void {
  const origin = readIssuerRegistryNode(deployment, deployment.refs.originNode);
  const emptyKey = (c: Credential) => c.kind === "key" && c.hash === "";
  if (
    origin.key !== "" ||
    !/^(?:[0-9a-f]{2}){28,32}$/i.test(origin.next) ||
    !emptyKey(origin.mintingLogic) ||
    !emptyKey(origin.transferLogic) ||
    !emptyKey(origin.thirdPartyLogic) ||
    !emptyKey(origin.unfrackingLogic) ||
    origin.globalStateCs !== ""
  ) {
    throw new Error("Live origin registry node datum does not match an authentic CIP-113 origin node.");
  }
}

/**
 * Load and fail-closed-verify the official CIP-113 Cardano Preprod core
 * deployment against the pinned bootstrap manifest, matching blueprint, and
 * live on-chain protocol NFTs.
 */
export async function loadPreprodCore(provider: BlockfrostProvider): Promise<CoreDeployment> {
  const [rawBootstrap, rawBlueprint] = await Promise.all([
    fetchVerifiedJson<unknown>(PREPROD_BOOTSTRAP_URL, PREPROD_BOOTSTRAP_SHA256, "Preprod bootstrap"),
    fetchVerifiedJson<unknown>(PREPROD_BLUEPRINT_URL, PREPROD_BLUEPRINT_SHA256, "CIP-113 blueprint"),
  ]);

  const bootstrap = validateBootstrap(rawBootstrap);
  const blueprint = validateBlueprint(rawBlueprint);

  const config: CoreConfig = {
    networkId: PREPROD_NETWORK_ID,
    maxInlineDatumBytes: bootstrap.maxInlineDatumBytes,
    alwaysFailNonce: "",
    protocolParamsRef: bootstrap.protocolParams.txInput,
    registryRef: bootstrap.registry.txInput,
    cborHexRef: bootstrap.issuance.txInput,
    upgradeConfigRef: bootstrap.upgradeMultisig.txInput,
  };

  const alwaysFailHash = bootstrap.issuance.alwaysFailScriptHash;
  const alwaysFail = await resolveAlwaysFailScript(provider, alwaysFailHash);

  const protocolParams = deriveVerifiedScript(
    blueprint,
    "protocol_params.protocol_params.mint",
    [outputRefData(config.protocolParamsRef)],
    bootstrap.protocolParams.policyId,
    "protocolParams",
  );
  const paramsPolicy = bootstrap.protocolParams.policyId;

  const issuanceCborHexMint = deriveVerifiedScript(
    blueprint,
    "issuance_cbor_hex_mint.issuance_cbor_hex_mint.mint",
    [outputRefData(config.cborHexRef), alwaysFailHash],
    bootstrap.issuance.policyId,
    "issuanceCborHexMint",
  );
  const cborHexCs = bootstrap.issuance.policyId;

  const registry = deriveVerifiedScript(
    blueprint,
    "registry.registry.mint",
    [outputRefData(config.registryRef), cborHexCs],
    bootstrap.registry.scriptHash,
    "registry",
  );
  const registryNodeCs = bootstrap.registry.scriptHash;

  const programmableLogicBase = deriveVerifiedScript(
    blueprint,
    "programmable_logic_base.programmable_logic_base.spend",
    [paramsPolicy],
    bootstrap.programmableLogicBase.scriptHash,
    "programmableLogicBase",
  );
  const programmableLogicBaseCred: Credential = {
    kind: "script",
    hash: bootstrap.programmableLogicBase.scriptHash,
  };

  const delegateParams: Data[] = [
    credentialToData(programmableLogicBaseCred),
    registryNodeCs,
    config.maxInlineDatumBytes,
  ];
  const transfer = deriveVerifiedScript(
    blueprint,
    "transfer.transfer.withdraw",
    delegateParams,
    bootstrap.transfer.scriptHash,
    "transfer",
  );
  const thirdParty = deriveVerifiedScript(
    blueprint,
    "third_party.third_party.withdraw",
    delegateParams,
    bootstrap.thirdParty.scriptHash,
    "thirdParty",
  );
  const unfracking = deriveVerifiedScript(
    blueprint,
    "unfracking.unfracking.withdraw",
    delegateParams,
    bootstrap.unfracking.scriptHash,
    "unfracking",
  );
  const issuanceLogic = deriveVerifiedScript(
    blueprint,
    "issuance_logic.issuance_logic.withdraw",
    [credentialToData(programmableLogicBaseCred), registryNodeCs, paramsPolicy, config.maxInlineDatumBytes],
    bootstrap.issuanceLogic.scriptHash,
    "issuanceLogic",
  );
  const programmableLogicGlobal = deriveVerifiedScript(
    blueprint,
    "programmable_logic_global.programmable_logic_global.withdraw",
    [
      bootstrap.transfer.scriptHash,
      bootstrap.thirdParty.scriptHash,
      bootstrap.programmableLogicGlobal.unfrackingParameter,
    ],
    bootstrap.programmableLogicGlobal.scriptHash,
    "programmableLogicGlobal",
  );
  const upgradeMultisig = deriveVerifiedScript(
    blueprint,
    "upgrade_multisig.upgrade_multisig.mint",
    [outputRefData(config.upgradeConfigRef)],
    bootstrap.upgradeMultisig.scriptHash,
    "upgradeMultisig",
  );

  const core: CoreScripts = {
    alwaysFail,
    protocolParams,
    issuanceCborHexMint,
    registry,
    programmableLogicBase,
    transfer,
    thirdParty,
    unfracking,
    issuanceLogic,
    programmableLogicGlobal,
    upgradeMultisig,
    alwaysFailHash,
    cborHexCs,
    registryNodeCs,
    paramsPolicy,
    programmableLogicBaseCred,
    transferHash: bootstrap.transfer.scriptHash,
    thirdPartyHash: bootstrap.thirdParty.scriptHash,
    unfrackingHash: bootstrap.unfracking.scriptHash,
    issuanceLogicHash: bootstrap.issuanceLogic.scriptHash,
    programmableLogicGlobalHash: bootstrap.programmableLogicGlobal.scriptHash,
    upgradeMultisigHash: bootstrap.upgradeMultisig.scriptHash,
  };

  const issuanceMintCode = findValidator(blueprint, "issuance_mint.issuance_mint.mint");

  const [protocolParamsUtxo, cborHexUtxo, originNodeUtxo] = await Promise.all([
    fetchLiveNftUtxo(
      provider,
      scriptAddressOf(paramsPolicy, PREPROD_NETWORK_ID),
      paramsPolicy + PROTOCOL_PARAMS_TOKEN_HEX,
      "ProtocolParams",
    ),
    fetchLiveNftUtxo(
      provider,
      scriptAddressOf(alwaysFailHash, PREPROD_NETWORK_ID),
      cborHexCs + ISSUANCE_CBOR_HEX_TOKEN_HEX,
      "IssuanceCborHex",
    ),
    fetchLiveNftUtxo(
      provider,
      scriptAddressOf(registryNodeCs, PREPROD_NETWORK_ID),
      registryNodeCs,
      "RegistryOriginNode",
    ),
  ]);

  verifyProtocolParamsDatum(protocolParamsUtxo, core);
  verifyIssuerTemplateCompatibility(cborHexUtxo, issuanceMintCode, paramsPolicy);

  const deployment: CoreDeployment = {
    config,
    core,
    refs: {
      protocolParams: protocolParamsUtxo,
      cborHex: cborHexUtxo,
      originNode: originNodeUtxo,
    },
    issuanceMintCode,
  };
  verifyOriginNode(deployment);
  return deployment;
}
