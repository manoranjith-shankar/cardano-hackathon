import {
  deserializeAddress,
  pubKeyAddress,
  serializeAddressObj,
  validity,
  type BlockfrostProvider,
  type PartEntry,
  type UTxO,
} from "@meshsdk/core";
import {
  type CoreDeployment,
} from "@contracts-library/meshjs";
import {
  issuerTransferAction,
  issuerTransferParts,
  issuerHoldingAddress,
  verifyIssuerRegistration,
  type IssuerInstrument,
} from "./issuer.js";

export type PreprodTransferErrorCode =
  | "invalid_params"
  | "unsupported_mode"
  | "network"
  | "holding_not_found"
  | "holding_ambiguous"
  | "instrument_mismatch";

export class PreprodTransferError extends Error {
  constructor(readonly code: PreprodTransferErrorCode, message: string) {
    super(message);
    this.name = "PreprodTransferError";
  }
}

const MAX_TRANSFER_AMOUNT = 9_223_372_036_854_775_807n;

function invalid(message: string): never {
  throw new PreprodTransferError("invalid_params", message);
}

function exactPreprodBaseKeyAddress(value: unknown, label: string): {
  bech32: string;
  payment: string;
  stake: string;
} {
  if (typeof value !== "string" || value.length > 256) {
    invalid(`Use a valid Preprod base-key ${label}.`);
  }
  const bech32 = value.trim();
  if (!bech32.startsWith("addr_test1")) {
    invalid(`Use a Preprod base-key ${label}.`);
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
      invalid(`Use a Preprod base-key ${label}.`);
    }
    return {
      bech32,
      payment: decoded.pubKeyHash,
      stake: decoded.stakeCredentialHash,
    };
  } catch (error) {
    if (error instanceof PreprodTransferError) throw error;
    invalid(`Use a Preprod base-key ${label}.`);
  }
}

function positiveAmount(value: unknown): bigint {
  let amount: bigint;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[1-9][0-9]*$/.test(trimmed)) {
      invalid("Enter a positive whole-number transfer amount.");
    }
    amount = BigInt(trimmed);
  } else if (typeof value === "bigint") {
    amount = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      invalid("Enter a positive whole-number transfer amount.");
    }
    amount = BigInt(value);
  } else {
    invalid("Enter a positive whole-number transfer amount.");
  }
  if (amount > MAX_TRANSFER_AMOUNT) {
    invalid("The transfer amount exceeds the supported bounded quantity.");
  }
  return amount;
}

function quantityAt(utxo: UTxO, unit: string): bigint | undefined {
  const quantity = utxo.output.amount.find(asset => asset.unit === unit)?.quantity;
  return quantity === undefined ? undefined : BigInt(quantity);
}

function plainAssetName(assetNameHex: string): string | undefined {
  if (!/^(?:[0-9a-f]{2}){0,32}$/.test(assetNameHex)) return undefined;
  try {
    const bytes = assetNameHex.match(/.{2}/g)?.map(byte => parseInt(byte, 16)) ?? [];
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

export async function latestBlockTimeMs(provider: BlockfrostProvider): Promise<number | undefined> {
  const candidate = provider as unknown as {
    fetchLatestBlock?: () => Promise<unknown>;
    get?: (path: string) => Promise<unknown>;
  };
  try {
    let block: unknown;
    if (typeof candidate.fetchLatestBlock === "function") {
      block = await candidate.fetchLatestBlock();
    } else if (typeof candidate.get === "function") {
      block = await candidate.get("blocks/latest");
    } else {
      return undefined;
    }
    if (!block || typeof block !== "object") return undefined;
    const raw = (block as { time?: unknown }).time;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return raw > 1_000_000_000_000 ? raw : raw * 1000;
    }
    if (typeof raw === "string") {
      if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const seconds = Number(raw);
        return Number.isFinite(seconds) ? (seconds > 1_000_000_000_000 ? seconds : seconds * 1000) : undefined;
      }
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function preprodTransferParts(args: {
  provider: BlockfrostProvider;
  deployment: CoreDeployment;
  instrument: IssuerInstrument;
  registryNode: UTxO;
  settings: UTxO;
  payerAddress: string;
  params: Record<string, unknown>;
}): Promise<PartEntry[]> {
  if (args.deployment.config.networkId !== 0) {
    throw new PreprodTransferError("network", "Use a Cardano Preprod deployment.");
  }
  if (args.params.mode !== "transfer") {
    throw new PreprodTransferError("unsupported_mode", "Only simple holder transfer is supported.");
  }

  const payer = exactPreprodBaseKeyAddress(args.payerAddress, "payer address");
  const explicitSender = args.params.fromAddress ?? args.params.senderAddress;
  let sourceStake = payer.stake;
  if (explicitSender !== undefined) {
    const sender = exactPreprodBaseKeyAddress(explicitSender, "sender address");
    if (sender.stake !== payer.stake) {
      throw new PreprodTransferError(
        "invalid_params",
        "The explicit sender must use the connected payer's stake credential.",
      );
    }
    sourceStake = sender.stake;
  }

  const recipientValue = args.params.toAddress ?? args.params.recipientAddress;
  const recipient = exactPreprodBaseKeyAddress(recipientValue, "recipient address");
  const amount = positiveAmount(args.params.amount);

  if (typeof args.params.policyId === "string" &&
      args.params.policyId.trim().toLowerCase() !== args.instrument.policy.policyId) {
    throw new PreprodTransferError("instrument_mismatch", "The policy ID does not match the supplied instrument.");
  }
  if (typeof args.params.assetName === "string") {
    const requested = args.params.assetName.trim();
    if (requested !== args.instrument.policy.assetName &&
        requested !== plainAssetName(args.instrument.policy.assetName)) {
      throw new PreprodTransferError("instrument_mismatch", "The asset name does not match the supplied instrument.");
    }
  }

  try {
    verifyIssuerRegistration(args.deployment, args.instrument.policy, args.registryNode);
  } catch (error) {
    throw new PreprodTransferError(
      "instrument_mismatch",
      error instanceof Error ? error.message : "The registry node does not match the supplied instrument.",
    );
  }

  if (
    args.settings.output.address !== args.instrument.settingsAddress ||
    quantityAt(args.settings, args.instrument.settingsNft) !== 1n
  ) {
    throw new PreprodTransferError("instrument_mismatch", "The settings output is not live for the supplied instrument.");
  }

  const unit = args.instrument.policy.policyId + args.instrument.policy.assetName;
  const sourceAddress = issuerHoldingAddress(args.deployment, sourceStake);
  let candidates: UTxO[];
  try {
    candidates = await args.provider.fetchAddressUTxOs(sourceAddress, unit);
  } catch {
    throw new PreprodTransferError("network", "Could not resolve the live Preprod holding.");
  }

  const matches = candidates.filter(utxo => {
    if (utxo.output.address !== sourceAddress) return false;
    if (utxo.output.plutusData || utxo.output.dataHash || utxo.output.scriptRef) return false;
    const nonLovelace = utxo.output.amount.filter(asset => asset.unit !== "lovelace");
    return nonLovelace.length === 1 &&
      nonLovelace[0].unit === unit &&
      BigInt(nonLovelace[0].quantity) > 0n;
  });
  if (matches.length === 0) {
    throw new PreprodTransferError("holding_not_found", "No live holding contains the exact requested instrument.");
  }
  const holding = matches.find(utxo => (quantityAt(utxo, unit) ?? 0n) >= amount);
  if (!holding) throw new PreprodTransferError("invalid_params", "Choose a quantity covered by one of your instrument holdings.");

  const blockTimeMs = await latestBlockTimeMs(args.provider);
  const actualMs = blockTimeMs ?? (Date.now() - 30_000);
  const validFrom = Math.floor((actualMs - 30_000) / 1000) * 1000;
  const expiresAt = validFrom + 300_000;
  if (!Number.isSafeInteger(validFrom) || !Number.isSafeInteger(expiresAt) || expiresAt <= validFrom) {
    throw new PreprodTransferError("network", "Could not establish a safe Preprod validity window.");
  }

  return issuerTransferParts({
    deployment: args.deployment,
    policy: args.instrument.policy,
    node: args.registryNode,
    holding,
    recipient: recipient.stake,
    quantity: amount,
    transferAction: issuerTransferAction(args.settings, args.registryNode),
    validFrom,
    expiresAt,
  });
}
