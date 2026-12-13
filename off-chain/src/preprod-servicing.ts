import {
  BlockfrostProvider,
  deserializeAddress,
  deserializeDatum,
  pubKeyAddress,
  serializeAddressObj,
  type Data,
  type PartEntry,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  nftNameFromRef,
  type CoreDeployment,
  type Credential,
  type SettingsDatum,
} from "@contracts-library/meshjs";
import {
  instrumentConfigData,
  issuerHoldingAddress,
  issuerTransferAction,
  issuerTransferParts,
  type IssuerInstrument,
} from "./issuer.js";
import {
  amountOf,
  attachCheckpointAuthorityParts,
  holderLimit,
  isStakeHash,
  prepareCheckpointAuthority,
  publishCheckpointParts,
  readCheckpoint,
  type CheckpointAuthority,
  type CheckpointHolder,
  type CheckpointReference,
  type InstrumentBinding,
  type ValidityWindow,
} from "./servicing.js";
import {
  checkpointVoteParts,
  claimDistributionParts,
  fundDistributionParts,
  openCheckpointVoteParts,
  prepareCheckpointVote,
  prepareDistribution,
  quoteDistribution,
  readCheckpointVote,
  readDistribution,
  reclaimDistributionParts,
  voteCommitment,
  type CheckpointVote,
  type Distribution,
  type DistributionTerms,
  type VoteTerms,
} from "./checkpoint-modules.js";
import {
  attachInstrumentVestingParts,
  cancelInstrumentRedemptionParts,
  fundInstrumentRedemptionParts,
  instrumentRedemption,
  instrumentVestingParts,
  prepareInstrumentVesting,
  publishRedemptionReferenceParts,
  readInstrumentRedemption,
  readInstrumentVesting,
  redeemInstrumentParts,
  vestedInstrumentQuantity,
  type InstrumentVesting,
  type Redemption,
  type VestingTerms,
} from "./instrument-custody.js";
import {
  PreprodInputError,
  type PreprodActionContext,
  type PreprodInstrumentState,
  type PreprodPrepared,
} from "./preprod-actions.js";

export type ServicingAction =
  | "checkpoint_attach"
  | "checkpoint_publish"
  | "distribution_fund"
  | "distribution_claim"
  | "distribution_reclaim"
  | "vote_open"
  | "vote_cast"
  | "vote_commit"
  | "vote_reveal"
  | "vote_close"
  | "vesting_attach"
  | "vesting_fund"
  | "vesting_release"
  | "vesting_revoke"
  | "settings_apply"
  | "redemption_fund"
  | "redemption_publish_ref"
  | "redemption_redeem"
  | "redemption_cancel";

export type PreprodServicingErrorCode =
  | "invalid_params"
  | "unsupported_action"
  | "not_found"
  | "conflict"
  | "network";

export class PreprodServicingError extends PreprodInputError {
  constructor(
    readonly status: number,
    readonly code: PreprodServicingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PreprodServicingError";
  }
}

type InstrumentConfig = Parameters<typeof instrumentConfigData>[0];
type JsonObject = Record<string, unknown>;
type WireData =
  | { constructor: bigint; fields: WireData[] }
  | { bytes: string }
  | { int: bigint }
  | { list: WireData[] };

const MAX_QUANTITY = 9_223_372_036_854_775_807n;
const SERVICING_ACTIONS = new Set<ServicingAction>([
  "checkpoint_attach",
  "checkpoint_publish",
  "distribution_fund",
  "distribution_claim",
  "distribution_reclaim",
  "vote_open",
  "vote_cast",
  "vote_commit",
  "vote_reveal",
  "vote_close",
  "vesting_attach",
  "vesting_fund",
  "vesting_release",
  "vesting_revoke",
  "settings_apply",
  "redemption_fund",
  "redemption_publish_ref",
  "redemption_redeem",
  "redemption_cancel",
]);

function badRequest(message: string): never {
  throw new PreprodServicingError(400, "invalid_params", message);
}

function conflict(message: string): never {
  throw new PreprodServicingError(409, "conflict", message);
}

function unavailable(message: string): never {
  throw new PreprodServicingError(503, "network", message);
}

const refOf = (input: UTxO["input"]) => `${input.txHash.toLowerCase()}#${input.outputIndex}`;
const sameInput = (a: UTxO["input"], b: UTxO["input"]) =>
  a.txHash.toLowerCase() === b.txHash.toLowerCase() && a.outputIndex === b.outputIndex;
const keyCred = (hash: string): Credential => ({ kind: "key", hash });

function asObject(value: unknown, label = "parameters"): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    badRequest(`Expected an object for ${label}.`);
  }
  return value as JsonObject;
}

function asString(value: unknown, label: string, maxLen = 256, required = true): string {
  if (!required && (value === undefined || value === null || value === "")) return "";
  if (typeof value !== "string" || value.length > maxLen || (required && !value.trim())) {
    badRequest(`Enter a valid ${label}.`);
  }
  return value.trim();
}

function asHex(value: unknown, bytes: number, label: string): string {
  const hex = asString(value, label, bytes * 2).toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(hex)) {
    badRequest(`Enter a ${bytes * 2}-character hexadecimal ${label}.`);
  }
  return hex;
}

function asPositiveBigInt(value: unknown, label: string): bigint {
  let amount: bigint;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[1-9][0-9]*$/.test(trimmed)) {
      badRequest(`Enter a positive whole number for ${label}.`);
    }
    amount = BigInt(trimmed);
  } else if (typeof value === "bigint") {
    amount = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      badRequest(`Enter a positive whole number for ${label}.`);
    }
    amount = BigInt(value);
  } else {
    badRequest(`Enter a positive whole number for ${label}.`);
  }
  if (amount <= 0n || amount > MAX_QUANTITY) {
    badRequest(`The ${label} must be between 1 and ${MAX_QUANTITY.toString()}.`);
  }
  return amount;
}

function asNonNegativeInt(value: unknown, label: string, max = Number.MAX_SAFE_INTEGER): number {
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^(?:0|[1-9][0-9]*)$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    badRequest(`Enter a valid whole number for ${label}.`);
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
    badRequest(`Enter a valid ${label} between 0 and ${max}.`);
  }
  return parsed;
}

function parseTimestampMs(value: unknown, label: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      badRequest(`Enter a valid non-negative POSIX millisecond timestamp for ${label}.`);
    }
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) badRequest(`Enter a valid ${label}.`);
    if (/^(?:0|[1-9][0-9]*)$/.test(trimmed)) {
      const ms = Number(trimmed);
      if (!Number.isSafeInteger(ms) || ms < 0) {
        badRequest(`Enter a valid POSIX millisecond timestamp for ${label}.`);
      }
      return ms;
    }
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
      badRequest(`Enter ${label} as an ISO-8601 UTC timestamp (with Z or offset) or POSIX ms.`);
    }
    const ms = Date.parse(trimmed);
    if (!Number.isSafeInteger(ms) || ms < 0) {
      badRequest(`Enter a valid ${label}.`);
    }
    return ms;
  }
  badRequest(`Enter a valid ${label}.`);
}

function parsePreprodPaymentAddress(value: unknown, label: string): {
  bech32: string;
  payment: string;
  stake?: string;
} {
  const bech32 = asString(value, label, 256);
  if (!bech32.startsWith("addr_test1")) {
    badRequest(`Use a Cardano Preprod address for ${label}.`);
  }
  try {
    const decoded = deserializeAddress(bech32);
    if (!decoded.pubKeyHash) {
      badRequest(`Use a key-controlled Preprod address for ${label}.`);
    }
    return { bech32, payment: decoded.pubKeyHash, stake: decoded.stakeCredentialHash || undefined };
  } catch (error) {
    if (error instanceof PreprodServicingError) throw error;
    badRequest(`Use a valid Cardano Preprod address for ${label}.`);
  }
}

function parsePreprodBaseKeyAddress(value: unknown, label: string): {
  bech32: string;
  payment: string;
  stake: string;
} {
  const bech32 = asString(value, label, 256);
  if (!bech32.startsWith("addr_test1")) {
    badRequest(`Use a Preprod base-key ${label}.`);
  }
  try {
    const decoded = deserializeAddress(bech32);
    if (
      !decoded.pubKeyHash ||
      !decoded.stakeCredentialHash ||
      decoded.stakeScriptCredentialHash ||
      serializeAddressObj(
        pubKeyAddress(decoded.pubKeyHash, decoded.stakeCredentialHash, false),
        0,
      ) !== bech32
    ) {
      badRequest(`Use a Preprod base-key ${label}.`);
    }
    return {
      bech32,
      payment: decoded.pubKeyHash,
      stake: decoded.stakeCredentialHash,
    };
  } catch (error) {
    if (error instanceof PreprodServicingError) throw error;
    badRequest(`Use a Preprod base-key ${label}.`);
  }
}

function parsePaymentKeyHash(value: unknown, label: string): string {
  const raw = asString(value, label, 256);
  if (/^[0-9a-f]{56}$/i.test(raw)) return raw.toLowerCase();
  return parsePreprodPaymentAddress(raw, label).payment;
}

function parseStakeKeyHash(value: unknown, label: string): string {
  const raw = asString(value, label, 256);
  if (/^[0-9a-f]{56}$/i.test(raw)) return raw.toLowerCase();
  return parsePreprodBaseKeyAddress(raw, label).stake;
}

function parseInputRef(value: unknown, label: string): UTxO["input"] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = /^([0-9a-f]{64})#([0-9]+)$/i.exec(trimmed);
    if (!match) {
      badRequest(`Enter ${label} in txHash#outputIndex format.`);
    }
    const outputIndex = Number(match[2]);
    if (!Number.isSafeInteger(outputIndex) || outputIndex < 0) {
      badRequest(`Invalid output index for ${label}.`);
    }
    return { txHash: match[1].toLowerCase(), outputIndex };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as JsonObject;
    return {
      txHash: asHex(record.txHash, 32, `${label} txHash`),
      outputIndex: asNonNegativeInt(record.outputIndex, `${label} outputIndex`, 65535),
    };
  }
  badRequest(`Enter ${label} in txHash#outputIndex format.`);
}

function optionalInputRef(
  params: JsonObject,
  key: string,
  txHashKey: string,
  indexKey: string,
  label: string,
): UTxO["input"] | undefined {
  if (params[key] !== undefined && params[key] !== "") {
    return parseInputRef(params[key], label);
  }
  if (params[txHashKey] !== undefined && params[txHashKey] !== "") {
    return {
      txHash: asHex(params[txHashKey], 32, `${label} txHash`),
      outputIndex: asNonNegativeInt(params[indexKey], `${label} outputIndex`, 65535),
    };
  }
  return undefined;
}

function requireInputRef(
  params: JsonObject,
  key: string,
  txHashKey: string,
  indexKey: string,
  label: string,
): UTxO["input"] {
  const found = optionalInputRef(params, key, txHashKey, indexKey, label);
  if (!found) badRequest(`Supply ${label} (txHash#outputIndex).`);
  return found;
}

function parsePaymentUnit(value: unknown): string {
  const raw = asString(value, "payment asset unit", 130);
  if (raw.toLowerCase() === "lovelace" || raw.toUpperCase() === "ADA") return "lovelace";
  const normalized = raw.includes(".") ? raw.replace(".", "") : raw;
  if (!/^[a-f0-9]{56}(?:[a-f0-9]{2}){0,32}$/i.test(normalized)) {
    badRequest("Use 'lovelace' or a native asset unit (<56-hex policyId><hex assetName>).");
  }
  return normalized.toLowerCase();
}

function defaultStakeHash(wallet: PreprodActionContext["wallet"]): string {
  const decoded = deserializeAddress(wallet.address);
  if (!decoded.stakeCredentialHash || decoded.stakeScriptCredentialHash) {
    badRequest("Connect a Preprod wallet address with a key stake credential, or supply a holder stake key/address.");
  }
  return decoded.stakeCredentialHash;
}

function pickSeedUtxo(wallet: PreprodActionContext["wallet"], explicit?: UTxO["input"], label = "seed"): UTxO {
  if (explicit) {
    const found = wallet.utxos.find((utxo) => sameInput(utxo.input, explicit));
    if (!found) {
      conflict(`The ${label} UTxO (${refOf(explicit)}) is not in the connected wallet's unspent outputs.`);
    }
    return found;
  }
  const collateralRefs = new Set(wallet.collateral.map((u) => refOf(u.input)));
  const candidates = wallet.utxos.filter((u) => !collateralRefs.has(refOf(u.input)));
  const pool = candidates.length > 1 ? candidates : wallet.utxos;
  // Prefer a pure-ADA non-collateral UTxO while leaving another UTxO for fees/funding if possible.
  const pureAda = pool.filter((u) => u.output.amount.length === 1);
  const chosen = pureAda[0] ?? pool[0];
  if (!chosen) {
    conflict("The connected wallet has no spendable UTxOs to allocate a module seed.");
  }
  return chosen;
}

function parseInstrumentConfigWire(data: WireData): InstrumentConfig {
  if (!("fields" in data) || data.constructor !== 0n || data.fields.length !== 3) {
    throw new PreprodServicingError(503, "network", "Live Settings datum has an unexpected InstrumentConfig shape.");
  }
  const [holders, terms, start] = data.fields;
  if (!("list" in holders) || !("bytes" in terms) || !("fields" in start)) {
    throw new PreprodServicingError(503, "network", "Live Settings datum InstrumentConfig fields could not be read.");
  }
  const eligibleHolders: Credential[] = holders.list.map((entry) => {
    if (
      !("fields" in entry) ||
      entry.fields.length !== 1 ||
      (entry.constructor !== 0n && entry.constructor !== 1n) ||
      !("bytes" in entry.fields[0])
    ) {
      throw new PreprodServicingError(503, "network", "Live Settings holder credential could not be decoded.");
    }
    return {
      kind: entry.constructor === 0n ? "key" : "script",
      hash: entry.fields[0].bytes.toLowerCase(),
    };
  });
  const [timestamp] = start.fields;
  const transferStart =
    start.constructor === 0n && timestamp && "int" in timestamp
      ? Number(timestamp.int)
      : null;
  return { eligibleHolders, termsHash: terms.bytes.toLowerCase(), transferStart };
}

function readSettingsDatum(settings: UTxO, fallbackConfig: InstrumentConfig): SettingsDatum {
  if (!settings.output.plutusData) {
    throw new PreprodServicingError(503, "network", "Live Settings UTxO is missing its inline datum.");
  }
  const parsed = deserializeDatum<WireData>(settings.output.plutusData);
  if (!("fields" in parsed) || parsed.constructor !== 0n || parsed.fields.length !== 3) {
    throw new PreprodServicingError(503, "network", "Live Settings UTxO has an unexpected datum structure.");
  }
  const [currentWire, nextWire, nextApplyWire] = parsed.fields;
  const currentConfig = parseInstrumentConfigWire(currentWire);
  const current = instrumentConfigData(currentConfig ?? fallbackConfig);

  let next: Data | null = null;
  if ("fields" in nextWire && nextWire.constructor === 0n && nextWire.fields.length === 1) {
    next = instrumentConfigData(parseInstrumentConfigWire(nextWire.fields[0]));
  } else if (!("fields" in nextWire) || nextWire.constructor !== 1n || nextWire.fields.length !== 0) {
    throw new PreprodServicingError(503, "network", "Live Settings UTxO has an unexpected next proposal field.");
  }

  let nextApply: number | null = null;
  if (
    "fields" in nextApplyWire &&
    nextApplyWire.constructor === 0n &&
    nextApplyWire.fields.length === 1 &&
    "int" in nextApplyWire.fields[0]
  ) {
    nextApply = Number(nextApplyWire.fields[0].int);
  } else if (!("fields" in nextApplyWire) || nextApplyWire.constructor !== 1n || nextApplyWire.fields.length !== 0) {
    throw new PreprodServicingError(503, "network", "Live Settings UTxO has an unexpected nextApply field.");
  }

  return { current, next, nextApply };
}

function sameConfig(a: InstrumentConfig, b: InstrumentConfig): boolean {
  return (
    a.termsHash === b.termsHash &&
    a.transferStart === b.transferStart &&
    a.eligibleHolders.length === b.eligibleHolders.length &&
    a.eligibleHolders.every(
      (cred, idx) => cred.kind === b.eligibleHolders[idx].kind && cred.hash === b.eligibleHolders[idx].hash,
    )
  );
}

function buildSettingsSpendForAttach(args: {
  p: PreprodActionContext;
  resolved: PreprodInstrumentState;
  win: ValidityWindow;
  params: JsonObject;
  proposedNextConfig?: InstrumentConfig;
}): PartEntry[] {
  const { p, resolved, win, params } = args;
  const { instrument, settings, config, terms } = resolved;
  const settingsDatum = readSettingsDatum(settings, config);
  const requestedAction = asString(params.settingsAction, "settings action", 16, false);
  const applyPending = params.applyPending === true || requestedAction === "apply";

  if (requestedAction && requestedAction !== "propose" && requestedAction !== "apply") {
    badRequest("settingsAction must be 'propose' or 'apply'.");
  }

  if (applyPending || (settingsDatum.next !== null && requestedAction !== "propose")) {
    if (settingsDatum.next === null || settingsDatum.nextApply === null) {
      conflict("No pending Settings proposal exists to apply.");
    }
    if (win.from < settingsDatum.nextApply) {
      conflict(
        `Pending Settings proposal cannot be applied before ${new Date(settingsDatum.nextApply).toISOString()} (window starts ${new Date(win.from).toISOString()}).`,
      );
    }
    const applyAuth = params.applierAddress
      ? keyCred(parsePaymentKeyHash(params.applierAddress, "applier address"))
      : terms.applier;
    return applyParts({
      script: instrument.settings,
      settingsUtxo: settings,
      datum: settingsDatum,
      validFrom: win.from,
      applyAuth,
    });
  }

  if (settingsDatum.next !== null) {
    conflict(
      "A Settings proposal is already pending on this instrument. Apply it (settings_apply or applyPending) before proposing another Settings change.",
    );
  }

  const nextConfig = args.proposedNextConfig ?? resolveNextConfigFromParams(config, params);
  if (sameConfig(nextConfig, config)) {
    badRequest(
      "Attaching a servicing module to an already-deployed instrument spends Settings via a proposal, which requires next config != current config (e.g. an updated newTermsHash, eligibleHolders, or transferStartTime).",
    );
  }

  return p.proposeSettings(resolved, nextConfig, win);
}

function resolveNextConfigFromParams(current: InstrumentConfig, params: JsonObject): InstrumentConfig {
  const termsHash =
    params.newTermsHash !== undefined && params.newTermsHash !== ""
      ? asHex(params.newTermsHash, 32, "new terms hash")
      : current.termsHash;

  let transferStart = current.transferStart;
  if (params.newTransferStartTime !== undefined) {
    if (params.newTransferStartTime === null || params.newTransferStartTime === "") {
      transferStart = null;
    } else {
      transferStart = parseTimestampMs(params.newTransferStartTime, "new transfer start time");
    }
  }

  let eligibleHolders = current.eligibleHolders;
  if (Array.isArray(params.newEligibleHolders)) {
    if (params.newEligibleHolders.length > holderLimit) {
      badRequest(`Eligible holders list cannot exceed ${holderLimit} entries.`);
    }
    const seen = new Set<string>();
    const parsed: Credential[] = [];
    for (const item of params.newEligibleHolders) {
      const hash = parseStakeKeyHash(item, "eligible holder");
      if (!seen.has(`key:${hash}`)) {
        seen.add(`key:${hash}`);
        parsed.push(keyCred(hash));
      }
    }
    eligibleHolders = parsed;
  }

  return { termsHash, transferStart, eligibleHolders };
}

async function fetchSingleModuleUtxo(
  provider: BlockfrostProvider,
  address: string,
  unit: string,
  label: string,
  requireDatum = true,
): Promise<UTxO> {
  let utxos: UTxO[];
  try {
    utxos = await provider.fetchAddressUTxOs(address, unit);
  } catch {
    unavailable(`Could not query live ${label} UTxO from Preprod.`);
  }
  const matching = utxos.filter(
    (u) => u.output.address === address && amountOf(u, unit) === 1n && (!requireDatum || Boolean(u.output.plutusData)),
  );
  if (matching.length === 0) {
    conflict(`No live ${label} state UTxO was found on Preprod.`);
  }
  if (matching.length > 1) {
    throw new PreprodServicingError(503, "network", `Multiple live ${label} state UTxOs were found on Preprod.`);
  }
  return matching[0];
}

async function checkpointBlockTime(provider: BlockfrostProvider, blockHash: string): Promise<number> {
  let block: { hash?: unknown; time?: unknown };
  try {
    block = await provider.get(`blocks/${blockHash}`);
  } catch (error) {
    if (String(error).includes("404")) badRequest("The checkpoint block was not found on Cardano Preprod.");
    unavailable("Could not verify the checkpoint block on Cardano Preprod.");
  }
  if (block?.hash !== blockHash || typeof block.time !== "number" || !Number.isSafeInteger(block.time * 1000) || block.time < 0) {
    unavailable("The checkpoint block metadata was unreadable.");
  }
  return block.time * 1000;
}

async function resolveCheckpointAuthorityAndState(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<{ authority: CheckpointAuthority; authorityUtxo: UTxO }> {
  const authoritySeed = requireInputRef(
    params,
    "authoritySeed",
    "authoritySeedTxHash",
    "authoritySeedOutputIndex",
    "checkpoint authority seed",
  );
  const administrator = params.administrator
    ? parsePaymentKeyHash(params.administrator, "checkpoint administrator")
    : p.wallet.payment;
  const authority = prepareCheckpointAuthority(binding, authoritySeed, administrator);
  const authorityUtxo = await fetchSingleModuleUtxo(
    p.provider,
    authority.address,
    authority.unit,
    "checkpoint authority",
  );
  return { authority, authorityUtxo };
}

async function resolveCheckpointRef(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<CheckpointReference> {
  const authoritySeed = requireInputRef(
    params,
    "authoritySeed",
    "authoritySeedTxHash",
    "authoritySeedOutputIndex",
    "checkpoint authority seed",
  );
  const administrator = params.administrator
    ? parsePaymentKeyHash(params.administrator, "checkpoint administrator")
    : p.wallet.payment;
  const authority = prepareCheckpointAuthority(binding, authoritySeed, administrator);

  let checkpointName: string;
  if (params.checkpointName !== undefined && params.checkpointName !== "") {
    checkpointName = asHex(params.checkpointName, 32, "checkpoint NFT name");
  } else {
    const checkpointSeed = requireInputRef(
      params,
      "checkpointSeed",
      "checkpointSeedTxHash",
      "checkpointSeedOutputIndex",
      "checkpoint name or seed",
    );
    checkpointName = nftNameFromRef(checkpointSeed);
  }

  const unit = authority.hash + checkpointName;
  const utxo = await fetchSingleModuleUtxo(p.provider, authority.address, unit, "checkpoint");
  try {
    return readCheckpoint(authority, checkpointName, utxo);
  } catch (error) {
    conflict(error instanceof Error ? error.message : "Live checkpoint datum did not match this instrument.");
  }
}

function parseDistributionTerms(
  checkpoint: CheckpointReference,
  seed: UTxO["input"],
  params: JsonObject,
): DistributionTerms {
  const paymentUnit = parsePaymentUnit(params.paymentUnit ?? "lovelace");
  const gross = asPositiveBigInt(params.gross, "distribution gross amount");
  const deadline = parseTimestampMs(params.deadline, "distribution deadline");
  if (deadline <= checkpoint.snapshot.recordAt) {
    badRequest("Distribution deadline must be after the checkpoint record timestamp.");
  }
  const reclaim = parsePreprodPaymentAddress(params.reclaimAddress, "reclaim address").bech32;
  const withholdingAddress = parsePreprodPaymentAddress(params.withholdingAddress, "withholding address").bech32;

  const exclusionsRaw = params.exclusions;
  const exclusions: string[] = [];
  if (exclusionsRaw !== undefined) {
    if (!Array.isArray(exclusionsRaw) || exclusionsRaw.length > holderLimit) {
      badRequest(`Supply at most ${holderLimit} excluded holders.`);
    }
    const seen = new Set<string>();
    for (const item of exclusionsRaw) {
      const h = parseStakeKeyHash(item, "excluded holder");
      if (!seen.has(h)) {
        seen.add(h);
        exclusions.push(h);
      }
    }
  }

  const withholdingRaw = params.withholding;
  const withholding: { holder: string; basisPoints: number }[] = [];
  if (withholdingRaw !== undefined) {
    if (!Array.isArray(withholdingRaw) || withholdingRaw.length > holderLimit) {
      badRequest(`Supply at most ${holderLimit} withholding rules.`);
    }
    const seen = new Set<string>();
    for (const entry of withholdingRaw) {
      const row = asObject(entry, "withholding rule");
      const holder = parseStakeKeyHash(row.holder, "withholding holder");
      if (seen.has(holder)) badRequest(`Duplicate withholding rule for holder ${holder}.`);
      seen.add(holder);
      const basisPoints = asNonNegativeInt(row.basisPoints, "withholding basis points", 10_000);
      withholding.push({ holder, basisPoints });
    }
  }

  return {
    seed,
    paymentUnit,
    gross,
    deadline,
    reclaim,
    withholdingAddress,
    exclusions,
    withholding,
  };
}

function parseVoteTerms(checkpoint: CheckpointReference, seed: UTxO["input"], params: JsonObject): VoteTerms {
  const proposalHash = asHex(params.proposalHash, 32, "proposal hash");
  const choices = asNonNegativeInt(params.choices, "choices", 8);
  if (choices < 2) badRequest("Polls require between 2 and 8 choices.");
  const opensAt = parseTimestampMs(params.opensAt, "poll open time");
  const voteDeadline = parseTimestampMs(params.voteDeadline, "voting deadline");
  if (opensAt < checkpoint.snapshot.recordAt) {
    badRequest("Poll open time must be at or after the checkpoint record time.");
  }
  if (voteDeadline <= opensAt) {
    badRequest("Voting deadline must be after poll open time.");
  }
  let revealDeadline: number | undefined;
  if (params.revealDeadline !== undefined && params.revealDeadline !== null && params.revealDeadline !== "") {
    revealDeadline = parseTimestampMs(params.revealDeadline, "reveal deadline");
    if (revealDeadline <= voteDeadline) {
      badRequest("Reveal deadline must be after the voting deadline.");
    }
  }
  return { seed, proposalHash, choices, opensAt, voteDeadline, revealDeadline };
}

function parseVestingTerms(
  walletPayment: string,
  seed: UTxO["input"],
  params: JsonObject,
): VestingTerms {
  const administrator = params.administrator
    ? parsePaymentKeyHash(params.administrator, "vesting administrator")
    : walletPayment;
  const beneficiary = parseStakeKeyHash(params.beneficiary, "beneficiary");
  const reserve = parseStakeKeyHash(params.reserve, "reserve");
  if (beneficiary === reserve) {
    badRequest("Beneficiary and reserve stake credentials must differ.");
  }
  const amount = asPositiveBigInt(params.amount, "vesting grant amount");
  const startsAt = parseTimestampMs(params.startsAt, "vesting start time");
  const cliff = parseTimestampMs(params.cliff, "vesting cliff time");
  const endsAt = parseTimestampMs(params.endsAt, "vesting end time");
  if (endsAt <= startsAt || cliff < startsAt || cliff > endsAt) {
    badRequest("Vesting schedule requires startsAt <= cliff <= endsAt and endsAt > startsAt.");
  }
  if (typeof params.revocable !== "boolean") {
    badRequest("Specify whether the vesting grant is revocable (boolean).");
  }
  return {
    seed,
    administrator,
    beneficiary,
    reserve,
    amount,
    startsAt,
    cliff,
    endsAt,
    revocable: params.revocable,
  };
}

function findDatumFreeHolding(
  utxos: readonly UTxO[],
  address: string,
  unit: string,
  predicate: (qty: bigint) => boolean,
): UTxO | undefined {
  return utxos.find((utxo) => {
    if (utxo.output.address !== address) return false;
    if (utxo.output.plutusData || utxo.output.dataHash || utxo.output.scriptRef) return false;
    const nonLovelace = utxo.output.amount.filter((asset) => asset.unit !== "lovelace");
    return nonLovelace.length === 1 && nonLovelace[0].unit === unit && predicate(BigInt(nonLovelace[0].quantity));
  });
}

async function handleCheckpointAttach(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  resolved: PreprodInstrumentState,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const win = await p.window();
  const explicitSeed = optionalInputRef(
    params,
    "authoritySeed",
    "authoritySeedTxHash",
    "authoritySeedOutputIndex",
    "authority seed",
  );
  const seed = pickSeedUtxo(p.wallet, explicitSeed, "checkpoint authority seed");
  const administrator = params.administrator
    ? parsePaymentKeyHash(params.administrator, "checkpoint administrator")
    : p.wallet.payment;
  const authority = prepareCheckpointAuthority(binding, seed.input, administrator);
  const settingsParts = buildSettingsSpendForAttach({
    p,
    resolved,
    win,
    params,
  });
  const attachParts = attachCheckpointAuthorityParts(authority, seed, resolved.node);
  const parts = [...settingsParts, ...attachParts];
  const description = `Attach checkpoint authority ${authority.hash} (authoritySeed=${refOf(seed.input)}, admin=${administrator})`;
  return p.build(parts, description, { exclude: [seed.input], validUntil: win.until });
}

async function handleCheckpointPublish(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const { authority, authorityUtxo } = await resolveCheckpointAuthorityAndState(p, binding, params);
  const win = await p.window();
  const explicitSeed = optionalInputRef(params, "seed", "seedTxHash", "seedOutputIndex", "checkpoint seed");
  const seed = pickSeedUtxo(p.wallet, explicitSeed, "checkpoint publication seed");
  if (params.snapshotMode !== undefined && params.snapshotMode !== "explicit") {
    badRequest("Supply an issuer-attested snapshot for a confirmed Preprod block.");
  }
  const blockHash = asHex(params.blockHash, 32, "confirmed block hash");
  const recordAt = await checkpointBlockTime(p.provider, blockHash);
  if (params.recordAt !== undefined && parseTimestampMs(params.recordAt, "checkpoint record time") !== recordAt) {
    badRequest("The checkpoint record time must match the confirmed block timestamp.");
  }
  if (recordAt >= win.until) {
    conflict("Wait for the Preprod checkpoint block to be within the transaction validity window.");
  }
  const publishWindow = { from: Math.max(win.from, recordAt), until: win.until };

  if (!Array.isArray(params.holders) || params.holders.length === 0 || params.holders.length > holderLimit) {
    badRequest(`Supply between 1 and ${holderLimit} attested holder weight entries.`);
  }
  const holders: CheckpointHolder[] = params.holders.map((entry, idx) => {
    const row = asObject(entry, `holder entry #${idx + 1}`);
    return {
      holder: parseStakeKeyHash(row.holder, `holder #${idx + 1}`),
      units: asPositiveBigInt(row.units, `units for holder #${idx + 1}`),
    };
  });
  holders.sort((a, b) => a.holder.localeCompare(b.holder));
  if (new Set(holders.map(holder => holder.holder)).size !== holders.length) {
    badRequest("Each holder can appear only once in an attested checkpoint.");
  }

  let published: ReturnType<typeof publishCheckpointParts>;
  try {
    published = publishCheckpointParts(
      authority,
      authorityUtxo,
      seed,
      { recordAt, blockHash, holders },
      publishWindow,
    );
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid checkpoint parameters.");
  }

  const description = `Publish attested checkpoint ${published.name} (${holders.length} holders, checkpointSeed=${refOf(seed.input)}, block=${blockHash.slice(0, 12)})`;
  return p.build(published.parts, description, { exclude: [seed.input], validUntil: publishWindow.until });
}

async function handleDistributionFund(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const checkpoint = await resolveCheckpointRef(p, binding, params);
  const explicitSeed = optionalInputRef(
    params,
    "distributionSeed",
    "distributionSeedTxHash",
    "distributionSeedOutputIndex",
    "distribution seed",
  );
  const seed = pickSeedUtxo(p.wallet, explicitSeed, "distribution seed");
  const terms = parseDistributionTerms(checkpoint, seed.input, params);
  const window = await p.window();
  const win = { ...window, until: Math.min(window.until, terms.deadline) };
  if (win.from >= win.until) conflict("The distribution funding deadline has passed.");

  let distribution: Distribution;
  let parts: PartEntry[];
  try {
    distribution = prepareDistribution(checkpoint, terms);
    parts = fundDistributionParts(distribution, { seed, window: win });
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid distribution parameters.");
  }
  const description = `Fund distribution ${distribution.hash} (${terms.gross} ${terms.paymentUnit}, distributionSeed=${refOf(seed.input)}, checkpoint=${checkpoint.name})`;
  return p.build(parts, description, { exclude: [seed.input], validUntil: win.until });
}

async function handleDistributionClaim(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const checkpoint = await resolveCheckpointRef(p, binding, params);
  const seedInput = requireInputRef(
    params,
    "distributionSeed",
    "distributionSeedTxHash",
    "distributionSeedOutputIndex",
    "distribution seed",
  );
  const terms = parseDistributionTerms(checkpoint, seedInput, params);
  const window = await p.window();
  const win = { ...window, until: Math.min(window.until, terms.deadline) };
  if (win.from >= win.until) conflict("The distribution claim deadline has passed.");
  let distribution: Distribution;
  try {
    distribution = prepareDistribution(checkpoint, terms);
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid distribution parameters.");
  }
  const state = await fetchSingleModuleUtxo(p.provider, distribution.address, distribution.unit, "distribution");
  const holder = params.holder ? parseStakeKeyHash(params.holder, "holder") : defaultStakeHash(p.wallet);
  const recipient = params.recipientAddress
    ? parsePreprodPaymentAddress(params.recipientAddress, "recipient address").bech32
    : p.wallet.address;

  const current = readDistribution(state);
  const quote = quoteDistribution(distribution, holder);
  if (current.closed) conflict("This distribution has already been closed.");
  if (current.claimed.includes(holder)) conflict("This holder has already claimed from this distribution.");
  if (quote.gross <= 0n || quote.gross > current.remaining) {
    conflict("This holder has no available distribution claim.");
  }

  const parts = claimDistributionParts(distribution, { state, window: win, holder, recipient });
  const description = `Claim ${quote.net} ${terms.paymentUnit} (withheld ${quote.withheld}) from distribution ${distribution.hash}`;
  return p.build(parts, description, { validUntil: win.until });
}

async function handleDistributionReclaim(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const checkpoint = await resolveCheckpointRef(p, binding, params);
  const win = await p.window();
  const seedInput = requireInputRef(
    params,
    "distributionSeed",
    "distributionSeedTxHash",
    "distributionSeedOutputIndex",
    "distribution seed",
  );
  const terms = parseDistributionTerms(checkpoint, seedInput, params);
  let distribution: Distribution;
  try {
    distribution = prepareDistribution(checkpoint, terms);
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid distribution parameters.");
  }
  const state = await fetchSingleModuleUtxo(p.provider, distribution.address, distribution.unit, "distribution");
  const current = readDistribution(state);
  if (current.closed) conflict("This distribution is already closed.");
  if (win.from < terms.deadline) {
    conflict(`Distribution cannot be reclaimed before ${new Date(terms.deadline).toISOString()}.`);
  }
  const parts = reclaimDistributionParts(distribution, { state, window: win });
  const description = `Reclaim ${current.remaining} ${terms.paymentUnit} from distribution ${distribution.hash}`;
  return p.build(parts, description);
}

async function handleVoteOpen(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const checkpoint = await resolveCheckpointRef(p, binding, params);
  const win = await p.window();
  const explicitSeed = optionalInputRef(params, "voteSeed", "voteSeedTxHash", "voteSeedOutputIndex", "vote seed");
  const seed = pickSeedUtxo(p.wallet, explicitSeed, "vote poll seed");
  const terms = parseVoteTerms(checkpoint, seed.input, params);

  let vote: CheckpointVote;
  let parts: PartEntry[];
  try {
    vote = prepareCheckpointVote(checkpoint, terms);
    parts = openCheckpointVoteParts(vote, { seed, window: win });
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid vote poll parameters.");
  }
  const modeLabel = terms.revealDeadline !== undefined ? "commit-reveal" : "transparent";
  const description = `Open ${modeLabel} poll ${vote.hash} (voteSeed=${refOf(seed.input)}, checkpoint=${checkpoint.name})`;
  return p.build(parts, description, { exclude: [seed.input] });
}

async function handleVoteAction(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  action: "vote_cast" | "vote_commit" | "vote_reveal" | "vote_close",
  params: JsonObject,
): Promise<PreprodPrepared> {
  const checkpoint = await resolveCheckpointRef(p, binding, params);
  const win = await p.window();
  const voteSeed = requireInputRef(params, "voteSeed", "voteSeedTxHash", "voteSeedOutputIndex", "vote seed");
  const terms = parseVoteTerms(checkpoint, voteSeed, params);

  let vote: CheckpointVote;
  try {
    vote = prepareCheckpointVote(checkpoint, terms);
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid vote poll parameters.");
  }
  const stateUtxo = await fetchSingleModuleUtxo(p.provider, vote.address, vote.unit, "vote poll");
  const state = readCheckpointVote(stateUtxo);
  if (state.closed) conflict("This poll is already closed.");

  if (action === "vote_close") {
    const closeAt = terms.revealDeadline ?? terms.voteDeadline;
    if (win.from < closeAt) {
      conflict(`Poll cannot be closed before ${new Date(closeAt).toISOString()}.`);
    }
    const parts = checkpointVoteParts(vote, { state: stateUtxo, window: win, action: { type: "close" } });
    return p.build(parts, `Close poll ${vote.hash}`);
  }

  const holder = params.holder ? parseStakeKeyHash(params.holder, "voter holder") : defaultStakeHash(p.wallet);
  const weight = checkpoint.snapshot.holders.find((h) => h.holder === holder)?.units ?? 0n;
  if (weight <= 0n) {
    conflict("This holder has zero voting weight in the referenced checkpoint.");
  }

  if (action === "vote_cast") {
    if (terms.revealDeadline !== undefined) {
      badRequest("This poll uses commit-reveal voting; use vote_commit and vote_reveal.");
    }
    const choice = asNonNegativeInt(params.choice, "vote choice", terms.choices - 1);
    if (win.from < terms.opensAt || win.until > terms.voteDeadline) {
      conflict("The voting window is not currently open.");
    }
    if (state.ballots.some((b) => b.holder === holder)) {
      conflict("This holder has already voted in this poll.");
    }
    const parts = checkpointVoteParts(vote, {
      state: stateUtxo,
      window: win,
      action: { type: "vote", holder, choice },
    });
    return p.build(parts, `Cast transparent vote (choice ${choice}, weight ${weight}) in poll ${vote.hash}`);
  }

  if (action === "vote_commit") {
    if (terms.revealDeadline === undefined) {
      badRequest("This poll is transparent; use vote_cast instead of vote_commit.");
    }
    if (win.from < terms.opensAt || win.until > terms.voteDeadline) {
      conflict("The commit window is not currently open.");
    }
    if (state.ballots.some((b) => b.holder === holder)) {
      conflict("This holder has already committed a ballot in this poll.");
    }
    let digest: string;
    if (params.digest !== undefined && params.digest !== "") {
      digest = asHex(params.digest, 32, "vote commitment digest");
    } else {
      const choice = asNonNegativeInt(params.choice, "vote choice", terms.choices - 1);
      const salt = asHex(params.salt, 32, "32-byte commitment salt");
      digest = voteCommitment(vote, holder, choice, salt);
    }
    const parts = checkpointVoteParts(vote, {
      state: stateUtxo,
      window: win,
      action: { type: "commit", holder, digest },
    });
    return p.build(parts, `Commit sealed vote (${digest.slice(0, 12)}…) in poll ${vote.hash}`);
  }

  // vote_reveal
  if (terms.revealDeadline === undefined) {
    badRequest("This poll is transparent and has no reveal phase.");
  }
  if (win.from < terms.voteDeadline || win.until > terms.revealDeadline) {
    conflict("The reveal window is not currently open.");
  }
  const choice = asNonNegativeInt(params.choice, "revealed vote choice", terms.choices - 1);
  const salt = asHex(params.salt, 32, "32-byte commitment salt");
  const prior = state.ballots.find((b) => b.holder === holder);
  if (!prior || prior.choice !== undefined) {
    conflict("No unrevealed commitment exists for this holder.");
  }
  const expectedDigest = voteCommitment(vote, holder, choice, salt);
  if (prior.commitment !== expectedDigest) {
    badRequest("The supplied choice and salt do not match the on-chain ballot commitment.");
  }
  const parts = checkpointVoteParts(vote, {
    state: stateUtxo,
    window: win,
    action: { type: "reveal", holder, choice, salt },
  });
  return p.build(parts, `Reveal sealed vote (choice ${choice}, weight ${weight}) in poll ${vote.hash}`);
}

async function handleVestingAttach(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  resolved: PreprodInstrumentState,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const { node, settings, config } = resolved;
  const win = await p.window();
  const explicitSeed = optionalInputRef(
    params,
    "vestingSeed",
    "vestingSeedTxHash",
    "vestingSeedOutputIndex",
    "vesting seed",
  );
  const seed = pickSeedUtxo(p.wallet, explicitSeed, "vesting grant seed");
  const terms = parseVestingTerms(p.wallet.payment, seed.input, params);
  let vesting: InstrumentVesting;
  try {
    vesting = prepareInstrumentVesting(binding, terms);
  } catch (error) {
    badRequest(error instanceof Error ? error.message : "Invalid vesting grant terms.");
  }

  const addRecipients = params.addRecipientsToEligibility !== false;
  let proposedNextConfig: InstrumentConfig | undefined;
  const settingsDatum = readSettingsDatum(settings, config);
  if (settingsDatum.next === null && params.settingsAction !== "apply" && params.applyPending !== true) {
    const nextHolders = [...config.eligibleHolders];
    const has = (c: Credential) => nextHolders.some((e) => e.kind === c.kind && e.hash === c.hash);
    if (!has(vesting.escrow)) nextHolders.push(vesting.escrow);
    if (addRecipients) {
      if (!has(keyCred(terms.beneficiary))) nextHolders.push(keyCred(terms.beneficiary));
      if (!has(keyCred(terms.reserve))) nextHolders.push(keyCred(terms.reserve));
    }
    if (nextHolders.length > holderLimit) {
      badRequest(`Adding vesting credentials exceeds the ${holderLimit}-holder Settings limit.`);
    }
    const baseNext = resolveNextConfigFromParams(config, params);
    proposedNextConfig = {
      ...baseNext,
      eligibleHolders: Array.isArray(params.newEligibleHolders) ? baseNext.eligibleHolders : nextHolders,
    };
  }

  const settingsParts = buildSettingsSpendForAttach({
    p,
    resolved,
    win,
    params,
    proposedNextConfig,
  });
  const registerStake = params.registerStake !== false;
  const attachParts = attachInstrumentVestingParts(vesting, seed, node, { registerStake });
  const description = `Attach vesting grant ${vesting.hash} (${terms.amount} units, vestingSeed=${refOf(seed.input)}, escrow=${vesting.escrowAddress})`;
  return p.build([...settingsParts, ...attachParts], description, { exclude: [seed.input], validUntil: win.until });
}

async function handleSettingsApply(
  p: PreprodActionContext,
  resolved: PreprodInstrumentState,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const { instrument, settings, config, terms } = resolved;
  const win = await p.window();
  const settingsDatum = readSettingsDatum(settings, config);
  if (settingsDatum.next === null || settingsDatum.nextApply === null) {
    conflict("No pending Settings proposal exists to apply.");
  }
  if (win.from < settingsDatum.nextApply) {
    conflict(
      `Pending Settings proposal cannot be applied before ${new Date(settingsDatum.nextApply).toISOString()}.`,
    );
  }
  const applyAuth = params.applierAddress
    ? keyCred(parsePaymentKeyHash(params.applierAddress, "applier address"))
    : terms.applier;
  const parts = applyParts({
    script: instrument.settings,
    settingsUtxo: settings,
    datum: settingsDatum,
    validFrom: win.from,
    applyAuth,
  });
  return p.build(parts, `Apply pending Settings proposal for ${instrument.policy.policyId}`, {
    validUntil: win.until,
  });
}

async function handleVestingFund(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  node: UTxO,
  settings: UTxO,
  config: InstrumentConfig,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const win = await p.window();
  const vestingSeed = requireInputRef(
    params,
    "vestingSeed",
    "vestingSeedTxHash",
    "vestingSeedOutputIndex",
    "vesting seed",
  );
  const terms = parseVestingTerms(p.wallet.payment, vestingSeed, params);
  const vesting = prepareInstrumentVesting(binding, terms);

  const stateUtxo = await fetchSingleModuleUtxo(p.provider, vesting.address, vesting.unit, "vesting grant");
  const state = readInstrumentVesting(stateUtxo);
  if (state.closed || state.released > 0n) {
    conflict("This vesting grant is already closed or partially released.");
  }

  const unit = binding.instrument.policyId + binding.instrument.assetName;
  const existingEscrow = await p.provider
    .fetchAddressUTxOs(vesting.escrowAddress, unit)
    .catch(() => unavailable("Could not check existing vesting escrow holdings on Preprod."));
  if (existingEscrow.some((u) => amountOf(u, unit) > 0n)) {
    conflict("The vesting escrow already holds instrument units.");
  }

  if (
    !config.eligibleHolders.some((c) => c.kind === "script" && c.hash === vesting.escrow.hash)
  ) {
    const datum = readSettingsDatum(settings, config);
    if (datum.next !== null) {
      conflict(
        "The vesting escrow credential is in a pending Settings proposal. Run settings_apply first so eligibility includes the escrow.",
      );
    }
  }

  const senderStake = params.fromAddress
    ? parseStakeKeyHash(params.fromAddress, "sender address")
    : defaultStakeHash(p.wallet);
  const senderHoldingAddress = issuerHoldingAddress(p.deployment, senderStake);
  let candidates: UTxO[];
  try {
    candidates = await p.provider.fetchAddressUTxOs(senderHoldingAddress, unit);
  } catch {
    unavailable("Could not fetch sender programmable holdings from Preprod.");
  }
  const holding = findDatumFreeHolding(candidates, senderHoldingAddress, unit, (qty) => qty >= terms.amount);
  if (!holding) {
    conflict(`No datum-free holding at ${senderHoldingAddress} covers ${terms.amount} units to fund vesting.`);
  }

  const parts = issuerTransferParts({
    deployment: p.deployment,
    policy: binding.instrument,
    node,
    holding,
    recipient: vesting.escrow,
    quantity: terms.amount,
    transferAction: issuerTransferAction(settings, node),
    validFrom: win.from,
    expiresAt: win.until,
  });
  return p.build(parts, `Fund vesting escrow ${vesting.escrowAddress} with ${terms.amount} units`);
}

async function handleVestingSpend(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  node: UTxO,
  settings: UTxO,
  action: "vesting_release" | "vesting_revoke",
  params: JsonObject,
): Promise<PreprodPrepared> {
  const win = await p.window();
  const vestingSeed = requireInputRef(
    params,
    "vestingSeed",
    "vestingSeedTxHash",
    "vestingSeedOutputIndex",
    "vesting seed",
  );
  const terms = parseVestingTerms(p.wallet.payment, vestingSeed, params);
  const vesting = prepareInstrumentVesting(binding, terms);

  const stateUtxo = await fetchSingleModuleUtxo(p.provider, vesting.address, vesting.unit, "vesting grant");
  const state = readInstrumentVesting(stateUtxo);
  if (state.closed) conflict("This vesting grant is already closed.");

  const remaining = terms.amount - state.released;
  const unit = binding.instrument.policyId + binding.instrument.assetName;
  let escrowUtxos: UTxO[];
  try {
    escrowUtxos = await p.provider.fetchAddressUTxOs(vesting.escrowAddress, unit);
  } catch {
    unavailable("Could not fetch vesting escrow holdings from Preprod.");
  }
  const holding = findDatumFreeHolding(escrowUtxos, vesting.escrowAddress, unit, (qty) => qty === remaining);
  if (!holding) {
    conflict(`Expected a single datum-free escrow holding with ${remaining} units at ${vesting.escrowAddress}.`);
  }

  if (action === "vesting_release") {
    const quantity = asPositiveBigInt(params.quantity, "release quantity");
    const vested = vestedInstrumentQuantity(terms, win.from);
    const available = vested - state.released;
    if (available <= 0n || quantity > available) {
      conflict(`Requested ${quantity} exceeds currently vested releasable units (${available > 0n ? available : 0n}).`);
    }
    const parts = instrumentVestingParts({
      vesting,
      registry: node,
      settings,
      holding,
      state: stateUtxo,
      window: win,
      action: { type: "release", quantity },
    });
    return p.build(parts, `Release ${quantity} vested units from grant ${vesting.hash}`);
  }

  if (!terms.revocable) {
    badRequest("This vesting grant is irrevocable.");
  }
  const parts = instrumentVestingParts({
    vesting,
    registry: node,
    settings,
    holding,
    state: stateUtxo,
    window: win,
    action: { type: "revoke" },
  });
  return p.build(parts, `Revoke vesting grant ${vesting.hash}`);
}

function resolveRedemptionOrThrow(binding: InstrumentBinding): Redemption {
  try {
    return instrumentRedemption(binding);
  } catch {
    badRequest("This instrument does not have the 0.3.0 redemption profile.");
  }
}

async function handleRedemptionFund(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  resolved: PreprodInstrumentState,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const redemption = resolveRedemptionOrThrow(binding);
  const existing = await p.provider
    .fetchAddressUTxOs(redemption.address, redemption.unit)
    .catch(() => unavailable("Could not check live redemption state on Preprod."));
  if (existing.some((u) => amountOf(u, redemption.unit) === 1n)) {
    conflict("The redemption reserve state is already funded.");
  }

  const seed = p.wallet.utxos.find((u) => sameInput(u.input, redemption.terms.seed));
  if (!seed) {
    conflict(
      `Reserved redemption seed (${refOf(redemption.terms.seed)}) is not available in the connected wallet.`,
    );
  }

  const issuer = params.issuerAddress
    ? keyCred(parsePaymentKeyHash(params.issuerAddress, "issuer address"))
    : resolved.terms.issuer;
  const parts = fundInstrumentRedemptionParts(redemption, seed, issuer);
  const reserveNote = redemption.terms.repayment
    ? ` with ${(redemption.terms.supply * redemption.terms.repayment.unitPrincipal).toString()} ${redemption.terms.repayment.paymentUnit}`
    : "";
  return p.build(parts, `Fund redemption state ${redemption.hash}${reserveNote}`, { exclude: [seed.input] });
}

async function handleRedemptionPublishRef(
  p: PreprodActionContext,
  binding: InstrumentBinding,
): Promise<PreprodPrepared> {
  const redemption = resolveRedemptionOrThrow(binding);
  const existing = await p.provider
    .fetchAddressUTxOs(redemption.address)
    .catch(() => unavailable("Could not check redemption reference outputs on Preprod."));
  if (existing.some((u) => u.output.scriptHash === redemption.hash || Boolean(u.output.scriptRef))) {
    conflict("A redemption reference script output is already published on Preprod.");
  }
  const parts = publishRedemptionReferenceParts(redemption);
  return p.build(parts, `Publish redemption reference script ${redemption.hash}`);
}

async function handleRedemptionRedeem(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  node: UTxO,
  settings: UTxO,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const redemption = resolveRedemptionOrThrow(binding);
  const win = await p.window();
  const quantity = asPositiveBigInt(params.quantity, "redemption quantity");
  const state = await fetchSingleModuleUtxo(p.provider, redemption.address, redemption.unit, "redemption state");
  const retired = readInstrumentRedemption(state);
  if (retired + quantity > redemption.terms.supply) {
    conflict(`Redemption of ${quantity} exceeds remaining supply (${redemption.terms.supply - retired}).`);
  }
  if (redemption.terms.repayment && win.from < redemption.terms.repayment.dueAt) {
    conflict(
      `Maturity repayment is not open until ${new Date(redemption.terms.repayment.dueAt).toISOString()}.`,
    );
  }

  let addressOutputs: UTxO[];
  try {
    addressOutputs = await p.provider.fetchAddressUTxOs(redemption.address);
  } catch {
    unavailable("Could not fetch redemption reference script from Preprod.");
  }
  const scriptReference = addressOutputs.find(
    (u) => u.output.scriptHash === redemption.hash || (!u.output.scriptHash && Boolean(u.output.scriptRef)),
  );
  if (!scriptReference) {
    conflict("Publish the redemption reference script before redeeming units.");
  }

  const holderStake = params.holderAddress
    ? parseStakeKeyHash(params.holderAddress, "holder address")
    : defaultStakeHash(p.wallet);
  const recipient = params.recipientAddress
    ? parsePreprodPaymentAddress(params.recipientAddress, "recipient address").bech32
    : p.wallet.address;

  const holdingAddress = issuerHoldingAddress(p.deployment, holderStake);
  const unit = binding.instrument.policyId + binding.instrument.assetName;
  let holderUtxos: UTxO[];
  try {
    holderUtxos = await p.provider.fetchAddressUTxOs(holdingAddress, unit);
  } catch {
    unavailable("Could not fetch holder programmable UTxOs from Preprod.");
  }
  const holding = findDatumFreeHolding(holderUtxos, holdingAddress, unit, (qty) => qty >= quantity);
  if (!holding) {
    conflict(`No datum-free holding at ${holdingAddress} covers ${quantity} units to redeem.`);
  }

  const parts = redeemInstrumentParts({
    redemption,
    registry: node,
    settings,
    holding,
    state,
    scriptReference,
    window: win,
    quantity,
    recipient,
  });
  return p.build(parts, `Redeem ${quantity} units under ${redemption.hash}`);
}

async function handleRedemptionCancel(
  p: PreprodActionContext,
  binding: InstrumentBinding,
  resolved: PreprodInstrumentState,
  params: JsonObject,
): Promise<PreprodPrepared> {
  const redemption = resolveRedemptionOrThrow(binding);
  const state = await fetchSingleModuleUtxo(p.provider, redemption.address, redemption.unit, "redemption state");
  if (readInstrumentRedemption(state) !== 0n) {
    conflict("A redemption reserve cannot be cancelled after units have been redeemed.");
  }
  const issuanceSeed = p.wallet.utxos.find((u) => sameInput(u.input, redemption.terms.issuanceSeed));
  if (!issuanceSeed) {
    conflict(
      `Reserved issuance seed (${refOf(redemption.terms.issuanceSeed)}) is unavailable; this instrument may already be issued.`,
    );
  }
  const issuer = params.issuerAddress
    ? keyCred(parsePaymentKeyHash(params.issuerAddress, "issuer address"))
    : resolved.terms.issuer;
  const recipient = params.recipientAddress
    ? parsePreprodPaymentAddress(params.recipientAddress, "recipient address").bech32
    : p.wallet.address;
  const parts = cancelInstrumentRedemptionParts(redemption, { state, issuanceSeed, issuer, recipient });
  return p.build(parts, `Cancel unissued redemption ${redemption.hash} and recover reserve`, {
    exclude: [issuanceSeed.input],
  });
}

export async function buildServicing(
  p: PreprodActionContext,
  params: Record<string, unknown>,
): Promise<PreprodPrepared> {
  if (p.deployment.config.networkId !== 0) {
    unavailable("Preprod servicing requires a Cardano Preprod deployment (networkId 0).");
  }
  const rawAction = params.action ?? params.mode;
  if (typeof rawAction !== "string" || !SERVICING_ACTIONS.has(rawAction as ServicingAction)) {
    throw new PreprodServicingError(
      400,
      "unsupported_action",
      `Unsupported servicing action: ${String(rawAction ?? "(none)")}.`,
    );
  }
  const action = rawAction as ServicingAction;
  const resolved = await p.resolveInstrument(params);
  const { instrument, node, settings, config } = resolved;
  const binding: InstrumentBinding = { deployment: p.deployment, instrument: instrument.policy };

  switch (action) {
    case "checkpoint_attach":
      return handleCheckpointAttach(p, binding, resolved, params);
    case "checkpoint_publish":
      return handleCheckpointPublish(p, binding, params);
    case "distribution_fund":
      return handleDistributionFund(p, binding, params);
    case "distribution_claim":
      return handleDistributionClaim(p, binding, params);
    case "distribution_reclaim":
      return handleDistributionReclaim(p, binding, params);
    case "vote_open":
      return handleVoteOpen(p, binding, params);
    case "vote_cast":
    case "vote_commit":
    case "vote_reveal":
    case "vote_close":
      return handleVoteAction(p, binding, action, params);
    case "vesting_attach":
      return handleVestingAttach(p, binding, resolved, params);
    case "settings_apply":
      return handleSettingsApply(p, resolved, params);
    case "vesting_fund":
      return handleVestingFund(p, binding, node, settings, config, params);
    case "vesting_release":
    case "vesting_revoke":
      return handleVestingSpend(p, binding, node, settings, action, params);
    case "redemption_fund":
      return handleRedemptionFund(p, binding, resolved, params);
    case "redemption_publish_ref":
      return handleRedemptionPublishRef(p, binding);
    case "redemption_redeem":
      return handleRedemptionRedeem(p, binding, node, settings, params);
    case "redemption_cancel":
      return handleRedemptionCancel(p, binding, resolved, params);
  }
}
