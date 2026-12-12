/**
 * CIP-113 core off-chain helpers traced from IOG ContractsLibrary v0.2.0
 * (`common.ts`, `cip113/core.ts`, `withdraw_zero.ts`).
 */

import {
  applyParamsToScript,
  certificate,
  type CertificatePart,
  type Data,
  deserializeAddress,
  mConStr0,
  mConStr1,
  type PlutusScript,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializeRewardAddress,
  type UTxO,
} from "@meshsdk/core";

import { cip113PlutusVersion, type Credential } from "./types.js";

export function credentialToData(c: Credential): Data {
  return c.kind === "key" ? mConStr0([c.hash]) : mConStr1([c.hash]);
}

export function addressToData(bech32: string): Data {
  const {
    pubKeyHash,
    scriptHash,
    stakeCredentialHash,
    stakeScriptCredentialHash,
  } = deserializeAddress(bech32);
  if (!pubKeyHash && !scriptHash) {
    throw new Error(`Cannot decode the payment credential of ${bech32}.`);
  }

  const payment = credentialToData(
    scriptHash
      ? { kind: "script", hash: scriptHash }
      : { kind: "key", hash: pubKeyHash },
  );

  const stake =
    stakeCredentialHash || stakeScriptCredentialHash
      ? mConStr0([
          mConStr0([
            credentialToData(
              stakeScriptCredentialHash
                ? { kind: "script", hash: stakeScriptCredentialHash }
                : { kind: "key", hash: stakeCredentialHash },
            ),
          ]),
        ])
      : mConStr1([]);

  return mConStr0([payment, stake]);
}

export function option<T>(value: T | null, wrap: (v: T) => Data): Data {
  return value === null ? mConStr1([]) : mConStr0([wrap(value)]);
}

/** Strip every CBOR bytestring wrapper (`58xx`/`59xxxx`) to the flat program. */
export function stripCborWrappers(hex: string): string {
  let h = hex;
  for (;;) {
    const tag = h.slice(0, 2);
    if (tag === "59") {
      h = h.slice(6, 6 + Number.parseInt(h.slice(2, 6), 16) * 2);
    } else if (tag === "58") {
      h = h.slice(4, 4 + Number.parseInt(h.slice(2, 4), 16) * 2);
    } else {
      break;
    }
  }
  return h;
}

/** Strip a single CBOR bytestring wrapper (double-CBOR -> single-CBOR). */
export function unwrapCborBytes(hex: string): string {
  const tag = Number.parseInt(hex.slice(0, 2), 16);
  const headerHexLen =
    tag === 0x58 ? 4 : tag === 0x59 ? 6 : tag === 0x5a ? 10 : 0;
  return hex.slice(headerHexLen);
}

/**
 * Apply parameters, returning `applyParamsToScript`'s double-CBOR form —
 * the form MeshJS expects for `script.code`.
 */
export function applyScript(code: string, params: Data[]): PlutusScript {
  const applied = applyParamsToScript(code, params, "Mesh") as string;
  return { code: applied, version: cip113PlutusVersion };
}

/** Ledger script hash (policy id / stake credential) of an applied script. */
export function scriptHashOf(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

/** Reward address of a script stake credential (for its withdraw-0). */
export function rewardAddressOf(hash: string, networkId: 0 | 1): string {
  return serializeRewardAddress(hash, true, networkId);
}

/** A script-address (optionally with a stake credential). */
export function scriptAddressOf(
  paymentHash: string,
  networkId: 0 | 1,
  stake?: { hash: string; isScript: boolean },
): string {
  return serializeAddressObj(
    scriptAddress(paymentHash, stake?.hash, stake?.isScript ?? false),
    networkId,
  );
}

export function registerWithdrawalScript(
  script: PlutusScript,
): CertificatePart {
  return certificate.stakeRegistration({
    stake: {
      type: "SCRIPT" as const,
      value: resolveScriptHash(script.code, script.version),
    },
    witness: { plutus: script, redeemer: { data: mConStr0([]) } },
  });
}

/** Canonical `reference_inputs` order: sorted by (txHash, outputIndex). */
export function sortReferenceInputs(inputs: UTxO[]): UTxO[] {
  return [...inputs].sort((a, b) => {
    const ha = a.input.txHash.toLowerCase();
    const hb = b.input.txHash.toLowerCase();
    if (ha !== hb) return ha < hb ? -1 : 1;
    return a.input.outputIndex - b.input.outputIndex;
  });
}

/** Index of `target` in the canonically-sorted reference-input set. */
export function referenceIndexOf(sorted: UTxO[], target: UTxO): number {
  const i = sorted.findIndex(
    (u) =>
      u.input.txHash === target.input.txHash &&
      u.input.outputIndex === target.input.outputIndex,
  );
  if (i === -1) {
    throw new Error(
      `reference input ${target.input.txHash}#${target.input.outputIndex} not in set`,
    );
  }
  return i;
}

export interface WithdrawalKey {
  hash: string;
  isScript: boolean;
}

export function compareWithdrawalKeys(
  a: WithdrawalKey,
  b: WithdrawalKey,
): number {
  if (a.isScript !== b.isScript) return a.isScript ? -1 : 1;
  const ha = a.hash.toLowerCase();
  const hb = b.hash.toLowerCase();
  return ha < hb ? -1 : ha > hb ? 1 : 0;
}

export function withdrawalIndexOf(
  all: WithdrawalKey[],
  target: WithdrawalKey,
): number {
  const sorted = [...all].sort(compareWithdrawalKeys);
  const i = sorted.findIndex(
    (w) =>
      w.isScript === target.isScript &&
      w.hash.toLowerCase() === target.hash.toLowerCase(),
  );
  if (i === -1) throw new Error(`withdrawal ${target.hash} not in the set`);
  return i;
}
