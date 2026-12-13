import { deserializeAddress, type UTxO } from "@meshsdk/core";
import { coversInstrumentHolding, PreprodInputError, type PreprodActionContext, type PreprodPrepared } from "./preprod-actions.js";
import { issuerSettlementParts, issuerTransferAction, issuerHoldingAddress } from "./issuer.js";

type Params = Record<string, unknown>;

function text(params: Params, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = params[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function positiveInteger(value: unknown, label: string): bigint {
  let result: bigint;
  if (typeof value === "string") {
    if (!/^\d+$/.test(value.trim())) throw new PreprodInputError(`Enter a valid ${label}.`);
    result = BigInt(value.trim());
  } else if (typeof value === "bigint") {
    result = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new PreprodInputError(`Enter a valid ${label}.`);
    result = BigInt(value);
  } else {
    throw new PreprodInputError(`Enter a valid ${label}.`);
  }
  if (result <= 0n) throw new PreprodInputError(`Enter a positive ${label}.`);
  return result;
}

function addressStake(address: unknown, label: string): { bech32: string; stake: string } {
  if (typeof address !== "string") throw new PreprodInputError(`Enter a valid ${label}.`);
  const bech32 = address.trim();
  if (!bech32.startsWith("addr_test1")) throw new PreprodInputError(`Use a Preprod ${label}.`);
  try {
    const decoded = deserializeAddress(bech32);
    if (!decoded.pubKeyHash || !decoded.stakeCredentialHash ||
        decoded.stakeScriptCredentialHash) throw new PreprodInputError();
    return { bech32, stake: decoded.stakeCredentialHash };
  } catch {
    throw new PreprodInputError(`Use a Preprod base-key ${label}.`);
  }
}

function lovelace(params: Params): bigint {
  if (params.priceLovelace !== undefined) return positiveInteger(params.priceLovelace, "settlement price");
  if (params.settlementLovelace !== undefined) return positiveInteger(params.settlementLovelace, "settlement price");
  const ada = text(params, "settlementAda", "priceAda", "paymentAda");
  if (!ada) throw new PreprodInputError("Enter a positive ADA settlement price.");
  const match = /^([0-9]+)(?:\.([0-9]{1,6}))?$/.exec(ada);
  if (!match) throw new PreprodInputError("Enter a valid ADA settlement price.");
  const whole = BigInt(match[1]);
  const fraction = (match[2] ?? "").padEnd(6, "0");
  const result = whole * 1_000_000n + BigInt(fraction || "0");
  if (result <= 0n) throw new PreprodInputError("Enter a positive ADA settlement price.");
  return result;
}

export async function buildSettlement(
  p: PreprodActionContext,
  params: Params,
): Promise<PreprodPrepared> {
  if (p.deployment.config.networkId !== 0) throw new PreprodInputError("Use a Cardano Preprod deployment.");
  const resolved = await p.resolveInstrument(params);
  const policyId = resolved.instrument.policy.policyId;
  const assetName = resolved.instrument.policy.assetName;
  const suppliedPolicy = text(params, "policyId");
  if (suppliedPolicy && suppliedPolicy.toLowerCase() !== policyId.toLowerCase()) {
    throw new PreprodInputError("The policy ID does not match the resolved instrument.");
  }
  const sellerAddress = text(params, "sellerAddress", "fromAddress");
  const sourceAddress = addressStake(text(params, "fromAddress") ?? sellerAddress, "seller address");
  const target = addressStake(p.wallet.address, "connected buyer address");
  const requestedBuyer = text(params, "buyerAddress", "toAddress");
  if (requestedBuyer && addressStake(requestedBuyer, "buyer address").stake !== target.stake) {
    throw new PreprodInputError("Connect the buyer’s wallet to fund this settlement.");
  }
  const seller = addressStake(sellerAddress, "seller address");
  if (seller.stake !== sourceAddress.stake) throw new PreprodInputError("The seller address must match the source holding.");
  const amount = positiveInteger(params.amount ?? params.quantity, "settlement asset quantity");
  const price = lovelace(params);
  const unit = policyId + resolved.instrument.policy.assetName;
  const sourceHoldingAddress = issuerHoldingAddress(p.deployment, sourceAddress.stake);
  let holdings: UTxO[];
  try {
    holdings = await p.provider.fetchAddressUTxOs(sourceHoldingAddress, unit);
  } catch {
    throw new PreprodInputError("Could not resolve the live Preprod holding.");
  }
  const holding = holdings.find(row => row.output.address === sourceHoldingAddress &&
    coversInstrumentHolding(row, unit, amount));
  if (!holding) throw new PreprodInputError("Choose a quantity covered by one live instrument holding.");

  const window = await p.window();
  const parts = issuerSettlementParts({
    deployment: p.deployment,
    policy: resolved.instrument.policy,
    node: resolved.node,
    holding,
    recipient: target.stake,
    quantity: amount,
    transferAction: issuerTransferAction(resolved.settings, resolved.node),
    validFrom: window.from,
    expiresAt: window.until,
    sellerAddress: seller.bech32,
    priceLovelace: price,
  });
  return p.build(parts, `Settle ${amount} units of ${assetName} for ${price} lovelace`, { validUntil: window.until });
}
